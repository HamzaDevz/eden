// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

// AYN's com.odin.mapping copies one external gamepad into a uinput device of its own (vendor 2020)
// and deletes the real gamepad's node: Android then only sees the copy, which has no motor, so that
// gamepad never rumbles. The real node is made again and the copy's taken away instead.

#pragma once

#include <cstdint>
#include <map>
#include <set>
#include <string>
#include <vector>

struct InputNode {
    std::string event;     ///< "event10"
    std::string name;
    uint32_t input = 0;    ///< Number of the input device, which only grows: a copy comes after its gamepad
    std::string vendor;    ///< As sysfs writes it, "2020" for AYN
    std::string dev;       ///< "13:74"
    bool has_node = false; ///< Whether /dev/input has it
    bool gamepad = false;
};

struct CopySwap {
    InputNode real;
    InputNode copy;
};

/// Pairs each gamepad whose node is gone with its copy: the first AYN device of the same name made
/// after it. The console's own gamepad, made by AYN at boot, comes before any external gamepad.
std::vector<CopySwap> FindCopies(const std::vector<InputNode>& nodes);

std::vector<InputNode> ReadInputNodes();

class AynCopies {
public:
    /// Called every second
    void Update();

private:
    std::map<uint32_t, int> hidden_scans; ///< By input number: ueventd may not have made the node yet
    std::map<uint32_t, InputNode> swapped; ///< Copies taken away, by their gamepad's input number
    std::set<uint32_t> given_up; ///< Gamepads AYN hid again after a swap, left with their copy
};
