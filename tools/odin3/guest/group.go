// SPDX-License-Identifier: GPL-3.0-or-later
package main

import (
	"bytes"
	"context"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"

	"github.com/coder/websocket"
)

func dropPrivileges() {
	if os.Getuid() != 0 {
		return
	}
	for _, err := range []error{syscall.Setgroups([]int{3003, 1004, 1007, 1011, 1015, 1028}), syscall.Setgid(shellID), syscall.Setuid(shellID)} {
		if err != nil {
			log.Fatal(err)
		}
	}
}

// Fail closed if the game leaves the foreground, even if the presence loop is
// waiting for the network. A dead parent must never leave a screen shared.
func watchGame(app string) {
	parent := os.Getppid()
	for {
		out, err := exec.Command("dumpsys", "activity", "activities").Output()
		ok := false
		for _, line := range bytes.Split(out, []byte("\n")) {
			if bytes.Contains(line, []byte(" ResumedActivity:")) {
				ok = bytes.Contains(line, []byte(" u0 "+app+"/")) && !bytes.Contains(line, []byte("ui.main.MainActivity"))
				break
			}
		}
		if err != nil || !ok || asleep() || os.Getppid() != parent || parent == 1 {
			os.Exit(0)
		}
		time.Sleep(time.Second)
	}
}

// Only an outbound connection. Closing it also tears down a direct WebRTC session.
func (s *server) group(origin string) {
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 512))
	auth := strings.TrimSpace(strings.TrimPrefix(string(raw), "Authorization: "))
	if err != nil || !strings.HasPrefix(auth, "Bearer ") {
		log.Fatal("Missing console authorization")
	}
	url := strings.Replace(origin, "http", "ws", 1) + "/api/host"
	for {
		err := s.serveGroup(url, auth)
		s.mutex.Lock()
		g := s.guest
		s.mutex.Unlock()
		if g != nil {
			s.leave(g)
		}
		log.Printf("Qui joue disconnected: %v", err)
		time.Sleep(2 * time.Second)
	}
}

func (s *server) serveGroup(url, auth string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	c, _, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {auth}}})
	cancel()
	if err != nil {
		return err
	}
	defer c.CloseNow()
	c.SetReadLimit(65536)
	log.Print("Qui joue connected")
	write := func(text string) error {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return c.Write(ctx, websocket.MessageText, []byte(text))
	}
	done := make(chan struct{})
	defer close(done)
	go func() {
		tick := time.NewTicker(15 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-done:
				return
			case <-tick.C:
				if write("ping") != nil {
					c.CloseNow()
					return
				}
			}
		}
	}()
	read := func() (websocket.MessageType, []byte, error) {
		for {
			ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
			kind, data, err := c.Read(ctx)
			cancel()
			if err != nil || kind != websocket.MessageText || string(data) != "pong" {
				return kind, data, err
			}
		}
	}
	for {
		kind, data, err := read()
		if err != nil {
			return err
		}
		if kind != websocket.MessageText {
			continue
		}
		msg := string(data)
		if strings.HasPrefix(msg, "relay ") {
			s.stream(c, strings.TrimPrefix(msg, "relay "), "Qui joue", read)
			return nil
		}
		if strings.HasPrefix(msg, "offer ") {
			ip, offer, _ := strings.Cut(strings.TrimPrefix(msg, "offer "), "\n")
			if addr := net.ParseIP(ip); addr != nil && addr.To4() == nil {
				offer = hiddenAddress.ReplaceAllString(offer, "$0\n${1}"+addr.String()+"${2}")
			}
			answer, err := s.welcome(offer)
			if err != nil {
				return err
			}
			if err = write(answer); err != nil {
				return err
			}
		}
	}
}
