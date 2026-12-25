// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

package main

import (
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"
)

const (
	scrcpyVersion     = "5.2"
	controlResetVideo = 17
	headerConfig      = 1 << 62
	headerKeyFrame    = 1 << 61
	shellID           = 2000
)

// capture runs scrcpy's server, which encodes the console's screen and sound
type capture struct {
	command *exec.Cmd
	control net.Conn
	conns   []net.Conn

	mutex     sync.Mutex
	lastReset time.Time
}

type quality struct {
	size    int
	bitRate int
}

type frameHandler func(data []byte, pts time.Duration, key bool)

func startCapture(jar string, q quality, audioCodec string, video, audio frameHandler) (*capture, error) {
	var id [4]byte
	rand.Read(id[:])
	name := fmt.Sprintf("%08x", binary.BigEndian.Uint32(id[:])&0x7fffffff)
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: "@scrcpy_" + name, Net: "unix"})
	if err != nil {
		return nil, err
	}
	defer listener.Close()

	c := &capture{}
	c.command = exec.Command("/system/bin/app_process", "/", "com.genymobile.scrcpy.Server",
		scrcpyVersion, "scid="+name, "log_level=info", "send_device_meta=false",
		"video_codec=h264", "max_fps=60",
		fmt.Sprintf("max_size=%d", q.size), fmt.Sprintf("video_bit_rate=%d", q.bitRate),
		// Constrained baseline 3.2 at a constant bitrate: every browser decodes it without delay
		"video_codec_options=profile=65536,level=1024,bitrate-mode=2,latency=1,priority=0,"+
			// Qualcomm's encoder gives each picture back in 9 ms instead of 13
			"vendor.qti-ext-enc-low-latency.enable=1",
		// The TV keeps its sound
		"audio_codec="+audioCodec, "audio_source=playback", "audio_dup=true",
		// cleanup would delete the jar
		"cleanup=false", "power_on=false", "clipboard_autosync=false")
	c.command.Env = append(os.Environ(), "CLASSPATH="+jar)
	c.command.Stdout = log.Writer()
	c.command.Stderr = log.Writer()
	if os.Getuid() == 0 {
		// The screen and the sound are only given to the shell user
		c.command.SysProcAttr = &syscall.SysProcAttr{
			Credential: &syscall.Credential{Uid: shellID, Gid: shellID}}
	}
	if err := c.command.Start(); err != nil {
		return nil, err
	}
	listener.SetDeadline(time.Now().Add(10 * time.Second))
	for range 3 {
		conn, err := listener.Accept()
		if err != nil {
			c.stop()
			return nil, fmt.Errorf("waiting for scrcpy: %w", err)
		}
		c.conns = append(c.conns, conn)
	}
	c.control = c.conns[2]
	go c.read("video", c.conns[0], video)
	go c.read("audio", c.conns[1], audio)
	// Nothing is expected from the console, but its messages must not pile up
	go io.Copy(io.Discard, c.control)
	return c, nil
}

func (c *capture) read(name string, conn net.Conn, handle frameHandler) {
	var codec [4]byte
	if _, err := io.ReadFull(conn, codec[:]); err != nil {
		log.Printf("No %s: %v", name, err)
		return
	}
	if binary.BigEndian.Uint32(codec[:]) <= 1 {
		log.Printf("The console could not capture its %s", name)
		return
	}
	var config []byte
	for {
		var header [12]byte
		if _, err := io.ReadFull(conn, header[:]); err != nil {
			if !errors.Is(err, net.ErrClosed) {
				log.Printf("The %s ended: %v", name, err)
			}
			return
		}
		flags := binary.BigEndian.Uint64(header[:8])
		if flags>>63 != 0 {
			log.Printf("Picture of %dx%d", uint32(flags), binary.BigEndian.Uint32(header[8:]))
			continue
		}
		data := make([]byte, binary.BigEndian.Uint32(header[8:]))
		if _, err := io.ReadFull(conn, data); err != nil {
			return
		}
		if flags&headerConfig != 0 {
			config = data
			continue
		}
		key := flags&headerKeyFrame != 0
		if name == "video" && key {
			data = append(append([]byte{}, config...), data...)
		}
		handle(data, time.Duration(flags&(headerKeyFrame-1))*time.Microsecond, key)
	}
}

// refresh asks for a whole picture, for a guest who lost part of one
func (c *capture) refresh() {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	if time.Since(c.lastReset) > time.Second {
		c.lastReset = time.Now()
		c.control.Write([]byte{controlResetVideo})
	}
}

func (c *capture) stop() {
	for _, conn := range c.conns {
		conn.Close()
	}
	c.command.Process.Kill()
	c.command.Wait()
}
