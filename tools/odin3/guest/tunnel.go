// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

package main

import (
	"context"
	"encoding/binary"
	"log"
	"net/http"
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
)

// tunnelled shows the game through the page's own tunnel, for guests whose network lets no direct
// connection in, as 5G does. TCP never loses a picture but falls behind instead: the page says
// which ones it got, and the console skips some rather than showing the past.
type tunnelled struct {
	*websocket.Conn
	guest *guest

	mutex    sync.Mutex
	sent     uint32
	seen     uint32
	skipping bool
}

func (t *tunnelled) Close() error {
	return t.CloseNow()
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
	read := func() ([]byte, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, data, err := conn.Read(ctx)
		return data, err
	}
	token, err := read()
	if err != nil {
		return
	}
	if !s.knows(string(token)) {
		time.Sleep(time.Second)
		conn.Close(4403, "unknown link")
		return
	}

	t := &tunnelled{Conn: conn}
	g := &guest{conn: t}
	t.guest = g
	log.Print("Guest connected through the tunnel")
	s.admit(g)
	defer func() {
		log.Print("Guest left the tunnel")
		s.leave(g)
	}()
	s.show(g, 6000000, "raw", t.picture, t.sound)
	for {
		data, err := read()
		if err != nil {
			return
		}
		if len(data) == 4 {
			t.mutex.Lock()
			t.seen = binary.LittleEndian.Uint32(data)
			t.mutex.Unlock()
		} else {
			s.input(g, data)
		}
	}
}
