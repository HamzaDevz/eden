// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

// Lets one guest join a local multiplayer game from a browser: the page served here shows the
// console's screen, plays its sound and turns the guest's gamepad into one of the console's.
// Only the page and the handshake go through the Cloudflare tunnel, the game itself goes straight
// to the guest over WebRTC, or through the tunnel too where no direct connection gets in. The link
// holds a secret made anew at each start, without which nothing is given, and the guest never gets
// more than the picture, the sound and a gamepad.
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

	// A guest whose network stalls twice within that time gets a lighter picture
	stallsApart = 30 * time.Second

	// The better picture comes back after that long without a stall, twice as long after each fall
	calmAtFirst = 30 * time.Second
)

// Mobile networks waver: the lighter the picture, the sooner it is there
var qualities = []quality{{1280, 4000000}, {1280, 2500000}, {960, 1500000}}

//go:embed page.html
var page []byte

var (
	tunnelLink = regexp.MustCompile(`https://[a-z0-9-]+\.trycloudflare\.com`)

	// Browsers hide the address of the machine behind such a name, but not the port
	hiddenAddress = regexp.MustCompile(`(?m)^(a=candidate:\S+ 1 udp \d+ )[0-9a-f-]+\.local( .*)$`)

	way = regexp.MustCompile(`(?m)^a=candidate:\S+ 1 udp \d+ (\S+) \d+ typ (\w+)`)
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

	// The place of the picture in qualities, kept for a guest who comes back
	level  int
	calm   time.Duration
	steady time.Time
}

type guest struct {
	conn         io.Closer
	audioCodec   string
	video, audio frameHandler

	mutex   sync.Mutex
	capture *capture
	closed  bool
	stalled time.Time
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
	ip := net.ParseIP(r.Header.Get("Cf-Connecting-Ip"))
	log.Printf("A guest asks over %s, reachable by %s", family(ip), ways(string(offer)))
	if family(ip) == "IPv6" {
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

func family(ip net.IP) string {
	switch {
	case ip == nil:
		return "a hidden address"
	case ip.To4() == nil:
		return "IPv6"
	}
	return "IPv4"
}

// ways lists how a side can be reached, without its addresses
func ways(sdp string) string {
	var list []string
	for _, candidate := range way.FindAllStringSubmatch(sdp, -1) {
		list = append(list, family(net.ParseIP(candidate[1]))+" "+candidate[2])
	}
	return strings.Join(list, ", ")
}

func (s *server) welcome(offer string) (string, error) {
	conn, err := s.api.NewPeerConnection(webrtc.Configuration{ICEServers: []webrtc.ICEServer{
		{URLs: []string{"stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"}}}})
	if err != nil {
		return "", err
	}
	g := &guest{conn: conn, audioCodec: "opus"}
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
		var missed, losing time.Time
		for {
			packets, _, err := videoSender.ReadRTCP()
			if err != nil {
				return
			}
			for _, packet := range packets {
				switch packet := packet.(type) {
				case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
					// Not the network's fault by itself: iPhones ask for it when their decoder fails or
					// the page is hidden, again and again until they get a whole picture
					if time.Since(missed) > 3*time.Second {
						log.Print("The guest missed a picture")
					}
					missed = time.Now()
					g.refresh()
				case *rtcp.ReceiverReport:
					for _, report := range packet.Reports {
						lost := int(report.FractionLost) * 100 / 256
						if lost < 10 {
							continue
						}
						if time.Since(losing) > 3*time.Second {
							log.Printf("The guest loses %d %% of the packets", lost)
							s.stall(g)
						}
						losing = time.Now()
					}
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
			if message.IsString {
				log.Printf("The guest's %.200q", message.Data)
				return
			}
			s.input(g, message.Data)
		})
	})
	conn.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		log.Printf("Guest %s", state)
		switch state {
		case webrtc.PeerConnectionStateConnected:
			if pair, err := videoSender.Transport().ICETransport().GetSelectedCandidatePair(); err == nil && pair != nil {
				log.Printf("Through %s to %s over %s", pair.Local.Typ, pair.Remote.Typ,
					family(net.ParseIP(pair.Remote.Address)))
			}
			var delay uint8
			for _, extension := range videoSender.GetParameters().HeaderExtensions {
				if extension.URI == playoutDelay {
					delay = uint8(extension.ID)
				}
			}
			g.video = sendTo(video, &codecs.H264Payloader{}, 90000, delay, 0)
			g.audio = sendTo(audio, &codecs.OpusPayloader{}, 48000, 0, 960)
			s.show(g)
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
	s.steady = time.Now()
	if s.pad != nil {
		// A page opened again counts from the start
		s.pad.sequence = 0
	}
	s.mutex.Unlock()
	if previous != nil {
		previous.close()
	}
}

func (s *server) show(g *guest) {
	s.mutex.Lock()
	q := qualities[s.level]
	s.mutex.Unlock()
	g.mutex.Lock()
	defer g.mutex.Unlock()
	if g.closed || g.capture != nil {
		return
	}
	capture, err := startCapture(s.jar, q, g.audioCodec, g.video, g.audio)
	if err != nil {
		log.Printf("Nothing to show: %v", err)
		go g.close()
		return
	}
	g.capture = capture
}

// stall is told each time a guest's network falls behind, and starts the picture again at the next
// quality down when that happens too often
func (s *server) stall(g *guest) {
	s.mutex.Lock()
	again := time.Since(g.stalled) < stallsApart
	g.stalled = time.Now()
	s.steady = g.stalled
	if !again || s.guest != g || s.level == len(qualities)-1 {
		s.mutex.Unlock()
		return
	}
	s.level++
	s.calm *= 2
	g.stalled = time.Time{} // the lighter picture gets its own two chances
	log.Printf("Lighter picture: %+v", qualities[s.level])
	s.mutex.Unlock()
	s.restart(g)
}

// restart shows the picture again at the quality of the moment
func (s *server) restart(g *guest) {
	g.mutex.Lock()
	if g.capture != nil && !g.closed {
		g.capture.stop()
		g.capture = nil
	}
	g.mutex.Unlock()
	s.show(g)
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

// asleep keeps the gamepad of a guest who left until the console is used again: AYN's service makes
// the other gamepads anew when one goes, which once woke the console up with the game and its sound
func asleep() bool {
	state, err := exec.Command("dumpsys", "power").Output()
	return err == nil && bytes.Contains(state, []byte("mWakefulness=")) &&
		!bytes.Contains(state, []byte("mWakefulness=Awake"))
}

// watchPad lets go of the buttons of a silent guest, then takes the gamepad of one who left
func (s *server) watchPad() {
	for range time.Tick(100 * time.Millisecond) {
		s.mutex.Lock()
		if s.guest == nil && time.Since(s.padIdle) > padGrace {
			s.level, s.calm = 0, calmAtFirst
		}
		if s.guest != nil && s.level > 0 && time.Since(s.steady) > s.calm {
			s.level--
			s.steady = time.Now()
			log.Printf("Better picture: %+v", qualities[s.level])
			go s.restart(s.guest)
		}
		if s.pad != nil {
			if s.guest == nil && time.Since(s.padIdle) > padGrace {
				if asleep() {
					s.padIdle = time.Now()
				} else {
					s.pad.close()
					s.pad = nil
					log.Print("The guest's gamepad is out")
				}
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
	foreground := flag.String("foreground", "", "stop when this game is no longer in front")
	group := flag.String("group", "", "Qui joue origin, console authorization on stdin")
	flag.Parse()
	if *group != "" {
		dropPrivileges()
		if *foreground != "" {
			go watchGame(*foreground)
		}
	}

	api, err := newAPI()
	if err != nil {
		log.Fatal(err)
	}
	s := &server{api: api, jar: filepath.Join(*directory, "scrcpy-server.jar"), token: rand.Text()}
	if *group != "" {
		go s.watchPad()
		s.group(*group)
		return
	}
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
