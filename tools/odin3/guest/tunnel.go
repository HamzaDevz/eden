// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

package main

import (
	"context"
	"encoding/binary"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	pictureDelta = iota
	pictureKey
	sound

	// Pictures on their way to the guest before the next ones are skipped, half a second
	maxBehind = 30
	// and before they start again
	caughtUp = 8

	// A guest who falls behind twice within that time gets a lighter picture
	stallsApart = 30 * time.Second
)

// Lighter than the direct connection: the tunnel carries nothing else, but mobile networks waver
var tunnelQualities = []quality{{1280, 4000000}, {1280, 2500000}, {960, 1500000}}

// tunnelled shows the game through the page's own tunnel, for guests whose network lets no direct
// connection in, as 5G does. TCP never loses a picture but falls behind instead: the page says
// which ones it got, and the console skips some rather than showing the past.
type tunnelled struct {
	*websocket.Conn
	server     *server
	guest      *guest
	audioCodec string

	mutex    sync.Mutex
	sent     uint32
	seen     uint32
	skipping bool
	stalled  time.Time
}

func (t *tunnelled) Close() error {
	return t.CloseNow()
}

func (t *tunnelled) show() {
	t.server.mutex.Lock()
	q := tunnelQualities[t.server.level]
	t.server.mutex.Unlock()
	t.server.show(t.guest, q, t.audioCodec, t.picture, t.sound)
}

// lighten starts the picture again at the next quality down
func (t *tunnelled) lighten() {
	s, g := t.server, t.guest
	s.mutex.Lock()
	if s.guest != g || s.level == len(tunnelQualities)-1 {
		s.mutex.Unlock()
		return
	}
	s.level++
	log.Printf("Lighter picture: %+v", tunnelQualities[s.level])
	s.mutex.Unlock()

	g.mutex.Lock()
	if g.capture != nil && !g.closed {
		g.capture.stop()
		g.capture = nil
	}
	g.mutex.Unlock()
	t.show()
}

func (t *tunnelled) send(message []byte) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	t.Write(ctx, websocket.MessageBinary, message)
}

func (t *tunnelled) picture(data []byte, _ time.Duration, key bool) {
	t.mutex.Lock()
	behind := t.sent - t.seen
	if t.skipping && key && behind <= caughtUp {
		t.skipping = false
	} else if !t.skipping && behind > maxBehind {
		t.skipping = true
		log.Print("The guest is behind, skipping pictures")
		if time.Since(t.stalled) < stallsApart {
			go t.lighten()
		}
		t.stalled = time.Now()
	}
	if t.skipping {
		t.mutex.Unlock()
		if behind <= caughtUp {
			go t.guest.refresh()
		}
		return
	}
	t.sent++
	number := t.sent
	t.mutex.Unlock()

	kind := byte(pictureDelta)
	if key {
		kind = pictureKey
	}
	t.send(append(binary.LittleEndian.AppendUint32([]byte{kind}, number), data...))
}

func (t *tunnelled) sound(data []byte, _ time.Duration, _ bool) {
	t.mutex.Lock()
	skipping := t.skipping
	t.mutex.Unlock()
	if !skipping {
		t.send(append([]byte{sound}, data...))
	}
}

func (s *server) tunnel(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	// The page never stays silent, even in the background
	read := func() (websocket.MessageType, []byte, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return conn.Read(ctx)
	}
	_, hello, err := read()
	if err != nil {
		return
	}
	// The token, then what the page can play and why its last connection ended
	token, about, _ := strings.Cut(string(hello), " ")
	if !s.knows(token) {
		time.Sleep(time.Second)
		conn.Close(4403, "unknown link")
		return
	}

	t := &tunnelled{Conn: conn, server: s, audioCodec: "raw"}
	if strings.HasPrefix(about, "opus") {
		t.audioCodec = "opus"
	}
	g := &guest{conn: t}
	t.guest = g
	log.Printf("Guest connected through the tunnel: %.200q %.200q", about, r.UserAgent())
	s.admit(g)
	defer s.leave(g)
	t.show()
	for {
		kind, data, err := read()
		if err != nil {
			log.Printf("Guest left the tunnel: %v", err)
			return
		}
		if kind == websocket.MessageText && strings.HasPrefix(string(data), "sound") {
			log.Printf("The guest's %.200q", data)
		} else if kind == websocket.MessageText {
			log.Printf("The guest needs a whole picture: %.200q", data)
			g.refresh()
		} else if len(data) == 4 {
			t.mutex.Lock()
			t.seen = binary.LittleEndian.Uint32(data)
			t.mutex.Unlock()
		} else {
			s.input(g, data)
		}
	}
}
