// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

// Built by test.sh and run on the console: checks FindCopies, then prints what it finds there

#include <cstdio>

#include "copies.h"

namespace {
int failures = 0;

void Expect(bool condition, const char* what) {
    if (!condition) {
        std::printf("FAIL %s\n", what);
        ++failures;
    }
}

InputNode Node(const char* event, const char* name, uint32_t input, const char* vendor,
               bool has_node, bool gamepad = true) {
    return {event, name, input, vendor, "13:70", has_node, gamepad};
}
} // namespace

int main(int argc, char** argv) {
    if (argc > 1) {
        // What the console holds now, changing nothing
        for (const InputNode& node : ReadInputNodes()) {
            if (node.gamepad) {
                std::printf("%s input%u %s %s%s\n", node.event.c_str(), node.input, node.vendor.c_str(),
                            node.name.c_str(), node.has_node ? "" : " (hidden)");
            }
        }
        for (const CopySwap& swap : FindCopies(ReadInputNodes())) {
            std::printf("swap %s <- copy %s\n", swap.real.event.c_str(), swap.copy.event.c_str());
        }
        return 0;
    }

    // Docked: the console's own gamepad (boot), the dongle's two gamepads, the first one copied
    const InputNode odin = Node("event8", "Xbox Wireless Controller", 8, "2020", true);
    const InputNode slot0 = Node("event10", "Xbox Wireless Controller", 72, "045e", false);
    const InputNode copy = Node("event11", "Xbox Wireless Controller", 73, "2020", true);
    const InputNode slot1 = Node("event12", "Xbox Wireless Controller", 74, "045e", true);
    std::vector<CopySwap> swaps = FindCopies({odin, slot0, copy, slot1});
    Expect(swaps.size() == 1, "one copy");
    Expect(!swaps.empty() && swaps[0].real.event == "event10" && swaps[0].copy.event == "event11",
           "slot0 paired with its copy, not with the console's gamepad");

    // Nothing hidden: the console's gamepad alone is no copy
    Expect(FindCopies({odin, slot1}).empty(), "no copy without a hidden gamepad");

    // A DualShock 4's copy keeps its name; its motion sensors are no gamepad
    const InputNode ds4 = Node("event13", "Wireless Controller", 109, "054c", false);
    const InputNode sensors =
        Node("event14", "Wireless Controller Motion Sensors", 110, "054c", false, false);
    const InputNode ds4_copy = Node("event15", "Wireless Controller", 112, "2020", true);
    swaps = FindCopies({odin, ds4, sensors, ds4_copy});
    Expect(swaps.size() == 1 && swaps[0].real.event == "event13" &&
               swaps[0].copy.event == "event15",
           "DualShock 4 paired by name");

    // A copy already taken away has no node: nothing to pair
    InputNode gone = copy;
    gone.has_node = false;
    Expect(FindCopies({odin, slot0, gone}).empty(), "copy without a node left alone");

    // padN lives as long as its gamepad, hidden, with the same numbers
    Expect(OwnNodeName("event10") == "pad10", "own node named after the event");
    InputNode hidden = Node("event10", "Xbox Wireless Controller", 30, "045e", false);
    InputNode shown = hidden;
    shown.has_node = true;
    Expect(StaleOwnNodes({hidden}, {{"pad10", "13:70"}}).empty(), "own node of a hidden gamepad kept");
    Expect(StaleOwnNodes({}, {{"pad10", "13:70"}}).size() == 1, "own node of a gamepad gone removed");
    Expect(StaleOwnNodes({hidden}, {{"pad10", "13:71"}}).size() == 1, "own node with other numbers removed");
    Expect(StaleOwnNodes({shown}, {{"pad10", "13:70"}}).size() == 1, "own node removed once eventN is back");

    std::printf("%s\n", failures == 0 ? "ok" : "failed");
    return failures == 0 ? 0 : 1;
}
