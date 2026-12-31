// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

package main

import (
	"context"
	"encoding/binary"
	"log"
	"net/http"
	"slices"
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

	// How often the time pictures take is written down
	tellEvery = 30 * time.Second
)

// tunnelled shows the game through the page's own tunnel, for guests whose network lets no direct
// connection in, as 5G does. TCP never loses a picture but falls behind instead: the page says
// which ones it got, and the console skips some rather than showing the past.
type tunnelled struct {
	*websocket.Conn
	server *server
	guest  *guest

	mutex    sync.Mutex
	sent     uint32
	seen     uint32
	skipping bool
	sentAt   [64]time.Time
	delays   []time.Duration
	told     time.Time
}

func (t *tunnelled) Close() error {
	return t.CloseNow()
}

// arrived notes that the guest got a picture, and how long that took there and back
func (t *tunnelled) arrived(number uint32) {
	t.mutex.Lock()
	defer t.mutex.Unlock()
	if number > t.sent {
		return
	}
	if t.seen = number; t.sent-number < uint32(len(t.sentAt)) {
		t.delays = append(t.delays, time.Since(t.sentAt[number%uint32(len(t.sentAt))]))
	}
	if len(t.delays) == 0 || time.Since(t.told) < tellEvery {
		return
	}
	slices.Sort(t.delays)
	n := len(t.delays)
	log.Printf("Pictures there and back: %d ms, one in twenty over %d ms, %d ms at worst",
		t.delays[n/2].Milliseconds(), t.delays[n*19/20].Milliseconds(), t.delays[n-1].Milliseconds())
	t.delays, t.told = nil, time.Now()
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
		go t.server.stall(t.guest)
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
	t.sentAt[number%uint32(len(t.sentAt))] = time.Now()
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

	s.stream(conn, about, r.UserAgent(), read)
}

func (s *server) stream(conn *websocket.Conn, about, agent string, read func() (websocket.MessageType, []byte, error)) {
	t := &tunnelled{Conn: conn, server: s, told: time.Now()}
	g := &guest{conn: t, audioCodec: "raw", video: t.picture, audio: t.sound}
	if strings.HasPrefix(about, "opus") {
		g.audioCodec = "opus"
	}
	t.guest = g
	log.Printf("Guest connected through the tunnel: %.200q %.200q", about, agent)
	s.admit(g)
	defer s.leave(g)
	s.show(g)
	for {
		kind, data, err := read()
		if err != nil {
			log.Printf("Guest left the tunnel: %v", err)
			return
		}
		if kind == websocket.MessageText &&
			(strings.HasPrefix(string(data), "sound") || strings.HasPrefix(string(data), "picture:")) {
			log.Printf("The guest's %.200q", data)
		} else if kind == websocket.MessageText {
			log.Printf("The guest needs a whole picture: %.200q", data)
			g.refresh()
		} else if len(data) == 4 {
			t.arrived(binary.LittleEndian.Uint32(data))
		} else {
			s.input(g, data)
		}
	}
}
