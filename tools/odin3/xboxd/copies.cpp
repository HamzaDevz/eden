// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

#include "copies.h"

#include <climits>
#include <cstdlib>
#include <fstream>
#include <sstream>

#include <dirent.h>
#include <glob.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <sys/xattr.h>
#include <unistd.h>

#include "log.h"

namespace {
constexpr const char* AYN_VENDOR = "2020";
constexpr unsigned BTN_SOUTH_BIT = 0x130;
constexpr gid_t INPUT_GROUP = 1004;
constexpr const char* INPUT_LABEL = "u:object_r:input_device:s0";
// A gamepad seen without its node this many scans in a row was hidden, not just being set up
constexpr int HIDDEN_SCANS = 2;
constexpr const char* OWN_PREFIX = "pad";

std::string ReadLine(const std::string& path) {
    std::ifstream file(path);
    std::string line;
    std::getline(file, line);
    return line;
}

/// sysfs writes the key bitmap as words of 64 bits, the highest first
bool HasKey(const std::string& bitmap, unsigned bit) {
    std::vector<std::string> words;
    std::istringstream stream(bitmap);
    for (std::string word; stream >> word;) {
        words.push_back(word);
    }
    const size_t index = bit / 64;
    if (index >= words.size()) {
        return false;
    }
    const unsigned long long word = std::strtoull(words[words.size() - 1 - index].c_str(), nullptr, 16);
    return (word >> (bit % 64)) & 1;
}

} // namespace

std::vector<InputNode> ReadInputNodes() {
    std::vector<InputNode> nodes;
    glob_t matches{};
    if (glob("/sys/class/input/event*", 0, nullptr, &matches) == 0) {
        for (size_t i = 0; i < matches.gl_pathc; ++i) {
            const std::string link = matches.gl_pathv[i];
            char resolved[PATH_MAX];
            if (realpath(link.c_str(), resolved) == nullptr) {
                continue;
            }
            // .../inputNNN/eventM
            const std::string path = resolved;
            const size_t input_at = path.rfind("/input", path.rfind('/') - 1);
            InputNode node;
            node.event = link.substr(link.rfind('/') + 1);
            node.input = static_cast<uint32_t>(std::strtoul(path.c_str() + input_at + 6, nullptr, 10));
            node.name = ReadLine(link + "/device/name");
            node.vendor = ReadLine(link + "/device/id/vendor");
            node.dev = ReadLine(link + "/dev");
            node.has_node = access(("/dev/input/" + node.event).c_str(), F_OK) == 0;
            node.gamepad = HasKey(ReadLine(link + "/device/capabilities/key"), BTN_SOUTH_BIT);
            nodes.push_back(node);
        }
    }
    globfree(&matches);
    return nodes;
}

std::vector<OwnNode> ReadOwnNodes() {
    std::vector<OwnNode> own;
    DIR* dir = opendir("/dev/input");
    if (dir == nullptr) {
        return own;
    }
    while (const dirent* entry = readdir(dir)) {
        const std::string name = entry->d_name;
        struct stat info{};
        if (name.starts_with(OWN_PREFIX) && stat(("/dev/input/" + name).c_str(), &info) == 0 &&
            S_ISCHR(info.st_mode)) {
            own.push_back({name, std::to_string(major(info.st_rdev)) + ":" + std::to_string(minor(info.st_rdev))});
        }
    }
    closedir(dir);
    return own;
}

std::string OwnNodeName(const std::string& event) {
    return OWN_PREFIX + event.substr(std::char_traits<char>::length("event"));
}

std::vector<std::string> StaleOwnNodes(const std::vector<InputNode>& nodes, const std::vector<OwnNode>& own) {
    std::vector<std::string> stale;
    for (const OwnNode& node : own) {
        bool live = false;
        for (const InputNode& input : nodes) {
            if (OwnNodeName(input.event) == node.name) {
                live = input.dev == node.dev && !input.has_node;
                break;
            }
        }
        if (!live) {
            stale.push_back(node.name);
        }
    }
    return stale;
}

namespace {

/// Makes the node as ueventd does: everyone may read and write it, input group, input label
bool MakeNode(const InputNode& node, const std::string& name) {
    unsigned major_number = 0;
    unsigned minor_number = 0;
    if (std::sscanf(node.dev.c_str(), "%u:%u", &major_number, &minor_number) != 2) {
        return false;
    }
    const std::string path = "/dev/input/" + name;
    const mode_t mask = umask(0);
    const int made = mknod(path.c_str(), S_IFCHR | 0666, makedev(major_number, minor_number));
    umask(mask);
    if (made != 0) {
        return false;
    }
    chown(path.c_str(), 0, INPUT_GROUP);
    lsetxattr(path.c_str(), "security.selinux", INPUT_LABEL, std::char_traits<char>::length(INPUT_LABEL) + 1, 0);
    return true;
}

const InputNode* Find(const std::vector<InputNode>& nodes, uint32_t input) {
    for (const InputNode& node : nodes) {
        if (node.input == input) {
            return &node;
        }
    }
    return nullptr;
}
} // namespace

std::vector<CopySwap> FindCopies(const std::vector<InputNode>& nodes) {
    std::vector<CopySwap> swaps;
    std::set<uint32_t> taken;
    for (const InputNode& real : nodes) {
        if (!real.gamepad || real.has_node || real.vendor == AYN_VENDOR) {
            continue;
        }
        const InputNode* copy = nullptr;
        for (const InputNode& node : nodes) {
            if (node.vendor == AYN_VENDOR && node.has_node && node.name == real.name &&
                node.input > real.input && !taken.contains(node.input) &&
                (copy == nullptr || node.input < copy->input)) {
                copy = &node;
            }
        }
        if (copy != nullptr) {
            taken.insert(copy->input);
            swaps.push_back({real, *copy});
        }
    }
    return swaps;
}

void AynCopies::Update() {
    const std::vector<InputNode> nodes = ReadInputNodes();

    std::map<uint32_t, int> hidden;
    for (const InputNode& node : nodes) {
        if (node.gamepad && !node.has_node && node.vendor != AYN_VENDOR) {
            hidden[node.input] = hidden_scans[node.input] + 1;
        }
    }
    hidden_scans = std::move(hidden);
    std::erase_if(given_up, [&](uint32_t input) { return Find(nodes, input) == nullptr; });
    for (const std::string& name : StaleOwnNodes(nodes, ReadOwnNodes())) {
        unlink(("/dev/input/" + name).c_str());
        Log::info("Node %s taken away, its gamepad is gone", name.c_str());
    }

    for (auto it = swapped.begin(); it != swapped.end();) {
        const InputNode* real = Find(nodes, it->first);
        if (real == nullptr) {
            it = swapped.erase(it);
            continue;
        }
        if (access(("/dev/input/" + OwnNodeName(real->event)).c_str(), F_OK) != 0) {
            // AYN hid it again: its copy comes back rather than leaving no gamepad at all
            const InputNode* copy = Find(nodes, it->second.input);
            const bool restored = copy != nullptr && !copy->has_node && MakeNode(*copy, copy->event);
            Log::error("Pad %s hidden again by AYN, copy %s %s", real->name.c_str(),
                       it->second.event.c_str(), restored ? "restored" : "gone");
            given_up.insert(it->first);
            it = swapped.erase(it);
            continue;
        }
        ++it;
    }

    for (const CopySwap& swap : FindCopies(nodes)) {
        if (hidden_scans[swap.real.input] < HIDDEN_SCANS || given_up.contains(swap.real.input) ||
            swapped.contains(swap.real.input)) {
            continue;
        }
        const std::string copy_path = "/dev/input/" + swap.copy.event;
        if (unlink(copy_path.c_str()) != 0) {
            Log::error("Could not take AYN's copy %s away", swap.copy.event.c_str());
            continue;
        }
        const std::string own = OwnNodeName(swap.real.event);
        if (!MakeNode(swap.real, own)) {
            MakeNode(swap.copy, swap.copy.event);
            Log::error("Could not make %s for %s, copy %s kept", own.c_str(), swap.real.event.c_str(),
                       swap.copy.event.c_str());
            given_up.insert(swap.real.input);
            continue;
        }
        Log::info("Pad %s back as %s (%s) in place of AYN's copy %s", swap.real.name.c_str(), own.c_str(),
                  swap.real.event.c_str(), swap.copy.event.c_str());
        swapped[swap.real.input] = swap.copy;
    }
}
