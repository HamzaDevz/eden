// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/unix"
)

// From linux/uinput.h and linux/input-event-codes.h
const (
	uiSetEvBit   = 0x40045564
	uiSetKeyBit  = 0x40045565
	uiSetAbsBit  = 0x40045567
	uiSetPhys    = 0x4008556c
	uiDevCreate  = 0x5501
	uiDevDestroy = 0x5502

	evSyn = 0
	evKey = 1
	evAbs = 3

	absX, absY, absZ    = 0, 1, 2
	absRX, absRY, absRZ = 3, 4, 5
	absHatX, absHatY    = 16, 17
	busUSB              = 3
)

// Bits of padState.buttons, in the order of the browser's "standard" gamepad mapping
const (
	bitSelect = 1 << 8
	bitStart  = 1 << 9
	bitUp     = 1 << 12
	bitDown   = 1 << 13
	bitLeft   = 1 << 14
	bitRight  = 1 << 15
)

// The guide button is left out: it would take everyone back to the console's home
var padKeys = []struct {
	bit  uint32
	code uint16
}{
	{1 << 0, 0x130}, // BTN_A
	{1 << 1, 0x131}, // BTN_B
	{1 << 2, 0x133}, // BTN_X
	{1 << 3, 0x134}, // BTN_Y
	{1 << 4, 0x136}, // BTN_TL
	{1 << 5, 0x137}, // BTN_TR
	{bitSelect, 0x13a},
	{bitStart, 0x13b},
	{1 << 10, 0x13d}, // BTN_THUMBL
	{1 << 11, 0x13e}, // BTN_THUMBR
}

// One message of the page, little endian
type padState struct {
	Sequence uint32
	Buttons  uint32
	Triggers [2]int16 // 0 to 1023
	Sticks   [4]int16 // left x, left y, right x, right y, pointing down
}

type pad struct {
	file     *os.File
	sequence uint32
	resting  bool
}

func ioctl(fd, request, value uintptr) error {
	if _, _, errno := unix.Syscall(unix.SYS_IOCTL, fd, request, value); errno != 0 {
		return errno
	}
	return nil
}

// newPad creates the same gamepad as xboxd's, which every emulator of the console already maps
func newPad() (*pad, error) {
	file, err := os.OpenFile("/dev/uinput", os.O_RDWR, 0)
	if err != nil {
		return nil, err
	}
	fd := file.Fd()
	set := func(request, value uintptr) {
		if e := ioctl(fd, request, value); e != nil && err == nil {
			err = e
		}
	}
	set(uiSetEvBit, evKey)
	for _, key := range padKeys {
		set(uiSetKeyBit, uintptr(key.code))
	}
	// The guide button still has to be announced for Android to match the controller's key layout
	set(uiSetKeyBit, 0x13c)
	set(uiSetEvBit, evAbs)

	device := struct {
		Name                             [80]byte
		Bus, Vendor, Product, Version    uint16
		Effects                          uint32
		Maximum, Minimum, Fuzz, Flatness [64]int32
	}{Bus: busUSB, Vendor: 0x045e, Product: 0x02ea, Version: 1}
	copy(device.Name[:], "Xbox Wireless Controller")
	axis := func(code, minimum, maximum, fuzz, flat int32) {
		set(uiSetAbsBit, uintptr(code))
		device.Minimum[code], device.Maximum[code] = minimum, maximum
		device.Fuzz[code], device.Flatness[code] = fuzz, flat
	}
	for _, code := range []int32{absX, absY, absRX, absRY} {
		axis(code, -32768, 32767, 255, 4095)
	}
	axis(absZ, 0, 1023, 3, 63)
	axis(absRZ, 0, 1023, 3, 63)
	axis(absHatX, -1, 1, 0, 0)
	axis(absHatY, -1, 1, 0, 0)

	// Android merges input devices with the same ids and location into one device
	phys := append([]byte("guest/slot0"), 0)
	set(uiSetPhys, uintptr(unsafe.Pointer(&phys[0])))
	var setup bytes.Buffer
	binary.Write(&setup, binary.LittleEndian, device)
	if _, e := file.Write(setup.Bytes()); e != nil && err == nil {
		err = e
	}
	set(uiDevCreate, 0)
	if err != nil {
		file.Close()
		return nil, fmt.Errorf("creating the gamepad: %w", err)
	}
	return &pad{file: file}, nil
}

func (p *pad) close() {
	ioctl(p.file.Fd(), uiDevDestroy, 0)
	p.file.Close()
}

// report applies a state unless a newer one came first: the channel does not keep the order
func (p *pad) report(state padState) {
	if int32(state.Sequence-p.sequence) <= 0 {
		return
	}
	p.sequence = state.Sequence
	p.resting = false
	p.apply(state)
}

// rest lets go of everything, for a guest who went silent
func (p *pad) rest() {
	if !p.resting {
		p.resting = true
		p.apply(padState{})
	}
}

func (p *pad) apply(state padState) {
	// Select + Start quits the game for everyone
	if state.Buttons&bitStart != 0 {
		state.Buttons &^= bitSelect
	}

	type event struct {
		Time  [2]int64
		Type  uint16
		Code  uint16
		Value int32
	}
	var events []event
	emit := func(kind, code uint16, value int32) {
		events = append(events, event{Type: kind, Code: code, Value: value})
	}
	held := func(bit uint32) int32 {
		if state.Buttons&bit != 0 {
			return 1
		}
		return 0
	}
	for _, key := range padKeys {
		emit(evKey, key.code, held(key.bit))
	}
	emit(evAbs, absX, int32(state.Sticks[0]))
	emit(evAbs, absY, int32(state.Sticks[1]))
	emit(evAbs, absRX, int32(state.Sticks[2]))
	emit(evAbs, absRY, int32(state.Sticks[3]))
	emit(evAbs, absZ, int32(state.Triggers[0]))
	emit(evAbs, absRZ, int32(state.Triggers[1]))
	emit(evAbs, absHatX, held(bitRight)-held(bitLeft))
	emit(evAbs, absHatY, held(bitDown)-held(bitUp))
	emit(evSyn, 0, 0)
	var data bytes.Buffer
	binary.Write(&data, binary.LittleEndian, events)
	p.file.Write(data.Bytes())
}
