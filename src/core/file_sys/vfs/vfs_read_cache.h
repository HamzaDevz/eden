// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once

#include <chrono>
#include <cstddef>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

#include "common/common_types.h"

namespace FileSys {

// Persistent copy in internal storage of what is read from large ROM files behind Android content
// URIs, so loads the game repeats are served from internal flash instead of a slow SD card.
class RomReadCache {
public:
    using Source = std::function<std::size_t(u8*, std::size_t, std::size_t)>;

    static std::shared_ptr<RomReadCache> Get(const std::string& path, u64 size);

    ~RomReadCache();
    RomReadCache(const RomReadCache&) = delete;
    RomReadCache& operator=(const RomReadCache&) = delete;

    std::size_t Read(u8* data, std::size_t length, std::size_t offset, const Source& source);

#ifdef __ANDROID__
private:
    RomReadCache(std::string dir, std::string key, u64 size);

    static void StartFlusher();
    static void FlushAll();

    std::size_t BlockBytes(std::size_t block) const;
    bool CanStore();
    void Store(const u8* data, std::size_t first, std::size_t last);
    bool ReadStored(u8* dest, std::size_t count, u64 position);
    bool Fill(u8* dest, std::size_t first, std::size_t last, u64 start, u64 stop,
              const Source& source);
    void Verify(const Source& source);
    void Flush();

    std::string dir;
    std::string key;
    u64 rom_size{};
    int bin_fd{-1};
    int map_fd{-1};
    bool valid{};
    bool enabled{true};
    bool verified{};
    bool store_failed{};
    bool touched{};
    bool space_ok{};
    std::chrono::steady_clock::time_point space_checked{};
    u64 stored_bytes{};
    u64 served_bytes{};
    std::vector<u8> present;
    std::vector<u8> scratch;
    std::mutex mutex;

    std::vector<std::pair<std::size_t, std::size_t>> pending;
    std::mutex pending_mutex;
#endif
};

} // namespace FileSys
