// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

// Lets one guest join a local multiplayer game from a browser: the page served here shows the
// console's screen, plays its sound and turns the guest's gamepad into one of the console's.
// Only the page and the handshake go through the Cloudflare tunnel, the game itself goes straight
// to the guest over WebRTC. The link holds a secret made anew at each start, without which nothing
// is given, and the guest never gets more than the picture, the sound and a gamepad.
package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"crypto/subtle"
	_ "embed"
	"encoding/binary"
	"flag"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
)

const (
	// Asks the browser to show each picture as it comes instead of smoothing them out
	playoutDelay = "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay"

	// The page repeats its state every 50 ms
	silence = 500 * time.Millisecond

	// A guest whose connection drops keeps their place in the game for that long
	padGrace = time.Minute
)

//go:embed page.html
var page []byte

var (
	tunnelLink = regexp.MustCompile(`https://[a-z0-9-]+\.trycloudflare\.com`)

	// Browsers hide the address of the machine behind such a name, but not the port
	hiddenAddress = regexp.MustCompile(`(?m)^(a=candidate:\S+ 1 udp \d+ )[0-9a-f-]+\.local( .*)$`)
)

type server struct {
	api   *webrtc.API
	jar   string
	token string

	mutex   sync.Mutex
	guest   *guest
	pad     *pad
	heard   time.Time
	padIdle time.Time

	// The place of the picture in tunnelQualities, kept for a guest who comes back
	level int
}

type guest struct {
	conn    io.Closer
	mutex   sync.Mutex
	capture *capture
	closed  bool
}

func (g *guest) close() {
	g.mutex.Lock()
	defer g.mutex.Unlock()
	if g.closed {
		return
	}
	g.closed = true
	if g.capture != nil {
		g.capture.stop()
	}
	go g.conn.Close()
}

// refresh asks for a whole picture, for a guest who missed part of one
func (g *guest) refresh() {
	g.mutex.Lock()
	defer g.mutex.Unlock()
	if g.capture != nil && !g.closed {
		g.capture.refresh()
	}
}

func newAPI() (*webrtc.API, error) {
	media := &webrtc.MediaEngine{}
	if err := media.RegisterDefaultCodecs(); err != nil {
		return nil, err
	}
	if err := media.RegisterHeaderExtension(webrtc.RTPHeaderExtensionCapability{URI: playoutDelay},
		webrtc.RTPCodecTypeVideo); err != nil {
		return nil, err
	}
	interceptors := &interceptor.Registry{}
	if err := webrtc.RegisterDefaultInterceptors(media, interceptors); err != nil {
		return nil, err
	}
	return webrtc.NewAPI(webrtc.WithMediaEngine(media),
		webrtc.WithInterceptorRegistry(interceptors)), nil
}

// sendTo packetizes frames onto a track at the time the console captured them. Frames of a known
// length follow each other exactly: browsers hear a hole in sound that is one sample late.
func sendTo(track *webrtc.TrackLocalStaticRTP, payloader rtp.Payloader, rate uint32,
	extension uint8, length int64) frameHandler {
	packetizer := rtp.NewPacketizer(1200, 0, 0, payloader, rtp.NewRandomSequencer(), rate)
	next := int64(-1)
	return func(data []byte, pts time.Duration, _ bool) {
		now := int64(pts/time.Microsecond) * int64(rate) / 1000000
		if gap := now - next; length != 0 && next >= 0 && max(gap, -gap) < int64(rate)/10 {
			now = next
		}
		next = now + length
		timestamp := uint32(now)
		for _, packet := range packetizer.Packetize(data, 0) {
			packet.Timestamp = timestamp
			if extension != 0 {
				packet.SetExtension(extension, []byte{0, 0, 0})
			}
			track.WriteRTP(packet)
		}
	}
}

func (s *server) knows(token string) bool {
	return subtle.ConstantTimeCompare([]byte(token), []byte(s.token)) == 1
}

func (s *server) join(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !s.knows(token) {
		time.Sleep(time.Second)
		http.Error(w, "unknown link", http.StatusForbidden)
		return
	}
	offer, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<16))
	if err != nil {
		http.Error(w, "bad offer", http.StatusBadRequest)
		return
	}
	// An IPv6 address is not translated on the way: the one asking is the one to connect to
	if ip := net.ParseIP(r.Header.Get("Cf-Connecting-Ip")); ip != nil && ip.To4() == nil {
		offer = hiddenAddress.ReplaceAll(offer, []byte("$0\n${1}"+ip.String()+"${2}"))
	}
	answer, err := s.welcome(string(offer))
	if err != nil {
		log.Printf("The guest could not join: %v", err)
		http.Error(w, "bad offer", http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/sdp")
	io.WriteString(w, answer)
}

func (s *server) welcome(offer string) (string, error) {
	conn, err := s.api.NewPeerConnection(webrtc.Configuration{ICEServers: []webrtc.ICEServer{
		{URLs: []string{"stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"}}}})
	if err != nil {
		return "", err
	}
	g := &guest{conn: conn}
	fail := func(err error) (string, error) {
		g.close()
		return "", err
	}

	video, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{
		MimeType: webrtc.MimeTypeH264, ClockRate: 90000,
		SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"},
		"video", "console")
	if err != nil {
		return fail(err)
	}
	audio, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{
		MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}, "audio", "console")
	if err != nil {
		return fail(err)
	}
	videoSender, err := conn.AddTrack(video)
	if err != nil {
		return fail(err)
	}
	audioSender, err := conn.AddTrack(audio)
	if err != nil {
		return fail(err)
	}
	// The interceptors only answer lost packets while the reports are read
	go func() {
		for {
			packets, _, err := videoSender.ReadRTCP()
			if err != nil {
				return
			}
			for _, packet := range packets {
				switch packet.(type) {
				case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
					g.refresh()
				}
			}
		}
	}()
	go func() {
		for {
			if _, _, err := audioSender.ReadRTCP(); err != nil {
				return
			}
		}
	}()

	conn.OnDataChannel(func(channel *webrtc.DataChannel) {
		channel.OnMessage(func(message webrtc.DataChannelMessage) {
			s.input(g, message.Data)
		})
	})
	conn.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		log.Printf("Guest %s", state)
		switch state {
		case webrtc.PeerConnectionStateConnected:
			if pair, err := videoSender.Transport().ICETransport().GetSelectedCandidatePair(); err == nil && pair != nil {
				log.Printf("Through %s to %s %s", pair.Local.Typ, pair.Remote.Typ, pair.Remote.Protocol)
			}
			var delay uint8
			for _, extension := range videoSender.GetParameters().HeaderExtensions {
				if extension.URI == playoutDelay {
					delay = uint8(extension.ID)
				}
			}
			s.show(g, quality{1280, 8000000}, "opus",
				sendTo(video, &codecs.H264Payloader{}, 90000, delay, 0),
				sendTo(audio, &codecs.OpusPayloader{}, 48000, 0, 960))
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			s.leave(g)
		}
	})

	gathered := webrtc.GatheringCompletePromise(conn)
	if err := conn.SetRemoteDescription(webrtc.SessionDescription{
		Type: webrtc.SDPTypeOffer, SDP: offer}); err != nil {
		return fail(err)
	}
	answer, err := conn.CreateAnswer(nil)
	if err != nil {
		return fail(err)
	}
	if err := conn.SetLocalDescription(answer); err != nil {
		return fail(err)
	}
	select {
	case <-gathered:
	case <-time.After(3 * time.Second):
	}

	s.admit(g)
	return conn.LocalDescription().SDP, nil
}

// admit gives the only place there is to the last guest who came
func (s *server) admit(g *guest) {
	s.mutex.Lock()
	previous := s.guest
	s.guest = g
	if s.pad != nil {
		// A page opened again counts from the start
		s.pad.sequence = 0
	}
	s.mutex.Unlock()
	if previous != nil {
		previous.close()
	}
}

func (s *server) show(g *guest, q quality, audioCodec string, video, audio frameHandler) {
	g.mutex.Lock()
	defer g.mutex.Unlock()
	if g.closed || g.capture != nil {
		return
	}
	capture, err := startCapture(s.jar, q, audioCodec, video, audio)
	if err != nil {
		log.Printf("Nothing to show: %v", err)
		go g.close()
		return
	}
	g.capture = capture
}

func (s *server) leave(g *guest) {
	g.close()
	s.mutex.Lock()
	defer s.mutex.Unlock()
	if s.guest == g {
		s.guest = nil
		s.padIdle = time.Now()
	}
}

func (s *server) input(g *guest, data []byte) {
	var state padState
	if len(data) == binary.Size(state) {
		binary.Read(bytes.NewReader(data), binary.LittleEndian, &state)
		s.play(g, state)
	}
}

func (s *server) play(g *guest, state padState) {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	if s.guest != g {
		return
	}
	s.heard = time.Now()
	if s.pad == nil {
		// The console only gets a gamepad once the guest touches theirs
		if state.Buttons == 0 {
			return
		}
		pad, err := newPad()
		if err != nil {
			log.Print(err)
			return
		}
		log.Print("The guest's gamepad is in")
		s.pad = pad
	}
	s.pad.report(state)
}

// watchPad lets go of the buttons of a silent guest, then takes the gamepad of one who left
func (s *server) watchPad() {
	for range time.Tick(100 * time.Millisecond) {
		s.mutex.Lock()
		if s.guest == nil && time.Since(s.padIdle) > padGrace {
			s.level = 0
		}
		if s.pad != nil {
			if s.guest == nil && time.Since(s.padIdle) > padGrace {
				s.pad.close()
				s.pad = nil
				log.Print("The guest's gamepad is out")
			} else if time.Since(s.heard) > silence {
				s.pad.rest()
			}
		}
		s.mutex.Unlock()
	}
}

// openTunnel keeps the page reachable from the Internet and writes the link to give to the guest
func openTunnel(binary, address, linkFile, token string) {
	for {
		// HTTP/2 gets through where UDP does not, and only the page and the handshake take it
		command := exec.Command(binary, "tunnel", "--no-autoupdate", "--protocol", "http2",
			"--url", "http://"+address)
		command.Env = append(os.Environ(), "HOME="+filepath.Dir(linkFile))
		output, err := command.StderrPipe()
		if err == nil {
			err = command.Start()
		}
		if err != nil {
			log.Fatalf("Opening the tunnel: %v", err)
		}
		link := ""
		lines := bufio.NewScanner(output)
		for lines.Scan() {
			line := lines.Text()
			if strings.Contains(line, " ERR ") {
				log.Print(line)
			}
			if found := tunnelLink.FindString(line); found != "" && found != "https://api.trycloudflare.com" {
				link = found
			}
			if link != "" && strings.Contains(line, "Registered tunnel connection") {
				// Opened before its name is known everywhere, the link stays dead for that browser
				time.Sleep(10 * time.Second)
				if err := os.WriteFile(linkFile, []byte(link+"/#"+token+"\n"), 0600); err != nil {
					log.Fatal(err)
				}
				log.Print("The link is ready")
			}
		}
		command.Wait()
		os.Remove(linkFile)
		log.Print("The tunnel closed, opened again with a new link")
		time.Sleep(5 * time.Second)
	}
}

func main() {
	directory := flag.String("dir", "/data/local/tmp/odin3/guest", "where the jar, cloudflared and the link are")
	address := flag.String("address", "127.0.0.1:8090", "where to listen")
	local := flag.Bool("local", false, "write a link for this machine only, without a tunnel")
	keep := flag.Bool("keep", false, "answer the link already given, its tunnel still being open")
	flag.Parse()

	api, err := newAPI()
	if err != nil {
		log.Fatal(err)
	}
	s := &server{api: api, jar: filepath.Join(*directory, "scrcpy-server.jar"), token: rand.Text()}
	http.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("X-Robots-Tag", "noindex")
		w.Write(page)
	})
	http.HandleFunc("POST /join", s.join)
	http.HandleFunc("GET /tunnel", s.tunnel)
	go s.watchPad()
	link := filepath.Join(*directory, "link")
	if *keep {
		given, err := os.ReadFile(link)
		if err != nil {
			log.Fatal(err)
		}
		_, token, _ := strings.Cut(strings.TrimSpace(string(given)), "#")
		if token == "" {
			log.Fatal("No link to keep")
		}
		s.token = token
	} else if *local {
		os.WriteFile(link, []byte("http://"+*address+"/#"+s.token+"\n"), 0600)
	} else {
		go openTunnel(filepath.Join(*directory, "cloudflared"), *address, link, s.token)
	}
	log.Fatal(http.ListenAndServe(*address, nil))
}
