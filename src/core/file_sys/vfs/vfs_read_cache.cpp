// SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

#include "core/file_sys/vfs/vfs_read_cache.h"

#ifdef __ANDROID__
#include <algorithm>
#include <cstring>
#include <filesystem>
#include <format>
#include <set>
#include <stop_token>
#include <thread>
#include <unordered_map>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <unistd.h>
#include "common/fs/fs_android.h"
#include "common/fs/path_util.h"
#include "common/logging.h"
#include "common/thread.h"
#endif

namespace FileSys {

#ifdef __ANDROID__
namespace {

constexpr u64 BlockSize = 4ULL << 10;
constexpr u64 MaxSpanRead = 2ULL << 20;
constexpr u64 MinRomSize = 64ULL << 20;
// Stop storing below this much free space; when opening a ROM, evict other ROMs up to the second.
constexpr u64 MinFreeSpace = 2ULL << 30;
constexpr u64 EvictTarget = 4ULL << 30;
// Eviction goes by the map's modification time: refreshed by stores, and by reads past this much
// (the game list only reads a little of each ROM).
constexpr u64 UseThreshold = 32ULL << 20;
constexpr auto FlushPeriod = std::chrono::seconds(2);
constexpr auto FlushSlice = std::chrono::milliseconds(100);

std::mutex registry_mutex;
std::unordered_map<std::string, std::weak_ptr<RomReadCache>> registry;

u64 FreeSpace(const std::string& dir) {
    struct statvfs info {};
    if (::statvfs(dir.c_str(), &info) != 0) {
        return 0;
    }
    return static_cast<u64>(info.f_bavail) * info.f_frsize;
}

// Removes the least recently opened caches of ROMs that are not open, until enough space is free.
void Evict(const std::string& dir, const std::set<std::string>& keep) {
    std::error_code ec;
    std::vector<std::pair<std::filesystem::file_time_type, std::string>> entries;
    for (const auto& entry : std::filesystem::directory_iterator{dir, ec}) {
        const auto& path = entry.path();
        if (path.extension() != ".map" || keep.contains(path.stem().string())) {
            continue;
        }
        entries.emplace_back(entry.last_write_time(ec), path.stem().string());
    }
    std::sort(entries.begin(), entries.end());
    for (const auto& [time, key] : entries) {
        if (FreeSpace(dir) >= EvictTarget) {
            break;
        }
        std::filesystem::remove(std::filesystem::path{dir} / (key + ".map"), ec);
        std::filesystem::remove(std::filesystem::path{dir} / (key + ".bin"), ec);
        LOG_INFO(Service_FS, "RomReadCache {}: evicted", key);
    }
}

} // namespace

RomReadCache::RomReadCache(std::string dir_, std::string key_, u64 size)
    : dir{std::move(dir_)}, key{std::move(key_)}, rom_size{size},
      present(static_cast<std::size_t>((size + BlockSize - 1) / BlockSize)) {
    const auto base = (std::filesystem::path{dir} / key).string();
    bin_fd = ::open((base + ".bin").c_str(), O_RDWR | O_CREAT | O_CLOEXEC, S_IRUSR | S_IWUSR);
    map_fd = ::open((base + ".map").c_str(), O_RDWR | O_CREAT | O_CLOEXEC, S_IRUSR | S_IWUSR);
    if (bin_fd < 0 || map_fd < 0) {
        return;
    }
    if (::pread(map_fd, present.data(), present.size(), 0) < 0 ||
        ::ftruncate(map_fd, static_cast<off_t>(present.size())) != 0) {
        return;
    }
    std::size_t blocks{};
    for (std::size_t block = 0; block < present.size(); ++block) {
        if (present[block] != 0) {
            present[block] = 1;
            stored_bytes += BlockBytes(block);
            ++blocks;
        }
    }
    LOG_INFO(Service_FS, "RomReadCache {}: {} of {} blocks present ({} MiB)", key, blocks,
             present.size(), stored_bytes >> 20);
    valid = true;
}

RomReadCache::~RomReadCache() {
    Flush();
    if (bin_fd >= 0) {
        ::close(bin_fd);
    }
    if (map_fd >= 0) {
        ::close(map_fd);
    }
}

void RomReadCache::StartFlusher() {
    static std::jthread flusher([](std::stop_token stop_token) {
        Common::SetCurrentThreadName("RomReadCache");
        Common::SetCurrentThreadToBackgroundWork();
        while (!stop_token.stop_requested()) {
            for (auto waited = std::chrono::milliseconds{0};
                 waited < FlushPeriod && !stop_token.stop_requested(); waited += FlushSlice) {
                std::this_thread::sleep_for(FlushSlice);
            }
            FlushAll();
        }
    });
}

void RomReadCache::FlushAll() {
    std::vector<std::shared_ptr<RomReadCache>> caches;
    {
        std::scoped_lock lk{registry_mutex};
        for (auto it = registry.begin(); it != registry.end();) {
            if (auto cache = it->second.lock()) {
                caches.push_back(std::move(cache));
                ++it;
            } else {
                it = registry.erase(it);
            }
        }
    }
    for (const auto& cache : caches) {
        cache->Flush();
    }
}

void RomReadCache::Flush() {
    std::vector<std::pair<std::size_t, std::size_t>> runs;
    {
        std::scoped_lock lk{pending_mutex};
        runs.swap(pending);
    }
    if (runs.empty()) {
        return;
    }
    // The data must be on disk before the map says it is there.
    if (::fdatasync(bin_fd) != 0) {
        return;
    }
    for (const auto& [first, last] : runs) {
        const std::vector<u8> ones(last - first, 1);
        if (::pwrite(map_fd, ones.data(), ones.size(), static_cast<off_t>(first)) !=
            static_cast<ssize_t>(ones.size())) {
            return;
        }
    }
}

std::size_t RomReadCache::BlockBytes(std::size_t block) const {
    return static_cast<std::size_t>(std::min(BlockSize, rom_size - block * BlockSize));
}

bool RomReadCache::CanStore() {
    if (store_failed) {
        return false;
    }
    const auto now = std::chrono::steady_clock::now();
    if (now - space_checked >= std::chrono::seconds(1)) {
        space_checked = now;
        space_ok = FreeSpace(dir) >= MinFreeSpace;
    }
    return space_ok;
}

// Writes blocks [first, last) whose contents start at data.
void RomReadCache::Store(const u8* data, std::size_t first, std::size_t last) {
    const u64 start = first * BlockSize;
    const u64 bytes = std::min<u64>(last * BlockSize, rom_size) - start;
    if (::pwrite(bin_fd, data, bytes, static_cast<off_t>(start)) != static_cast<ssize_t>(bytes)) {
        LOG_WARNING(Service_FS, "RomReadCache {}: write failed, no longer storing", key);
        store_failed = true;
        return;
    }
    std::fill(present.begin() + first, present.begin() + last, 1);
    stored_bytes += bytes;
    std::scoped_lock lk{pending_mutex};
    pending.emplace_back(first, last);
}

bool RomReadCache::ReadStored(u8* dest, std::size_t count, u64 position) {
    if (::pread(bin_fd, dest, count, static_cast<off_t>(position)) ==
        static_cast<ssize_t>(count)) {
        served_bytes += count;
        if (!touched && served_bytes >= UseThreshold) {
            touched = true;
            ::futimens(map_fd, nullptr);
        }
        return true;
    }
    LOG_WARNING(Service_FS, "RomReadCache {}: read failed at {:#x}, cache disabled", key, position);
    enabled = false;
    return false;
}

// Reads [start, stop) of the request, which falls in the missing blocks [first, last), from the
// source. A small span is read whole in one request so its edge blocks are stored too; a large one
// is read as asked and only the blocks it fully covers are stored.
bool RomReadCache::Fill(u8* dest, std::size_t first, std::size_t last, u64 start, u64 stop,
                        const Source& source) {
    if (!CanStore()) {
        return source(dest, stop - start, start) == stop - start;
    }
    const u64 span_start = first * BlockSize;
    const u64 span_stop = std::min<u64>(last * BlockSize, rom_size);
    if (span_stop - span_start <= MaxSpanRead) {
        scratch.resize(span_stop - span_start);
        if (source(scratch.data(), scratch.size(), span_start) != scratch.size()) {
            return false;
        }
        std::memcpy(dest, scratch.data() + (start - span_start), stop - start);
        Store(scratch.data(), first, last);
        return true;
    }
    if (source(dest, stop - start, start) != stop - start) {
        return false;
    }
    const std::size_t inner_first = static_cast<std::size_t>((start + BlockSize - 1) / BlockSize);
    const std::size_t inner_last = stop == rom_size ? last : static_cast<std::size_t>(stop / BlockSize);
    if (inner_last > inner_first) {
        Store(dest + (inner_first * BlockSize - start), inner_first, inner_last);
    }
    return true;
}

// The same URI and size may later hold another file: compare the first block with the source.
void RomReadCache::Verify(const Source& source) {
    const std::size_t bytes = BlockBytes(0);
    scratch.resize(BlockSize);
    if (source(scratch.data(), bytes, 0) != bytes) {
        return;
    }
    if (present[0] != 0) {
        std::vector<u8> stored(bytes);
        if (::pread(bin_fd, stored.data(), bytes, 0) == static_cast<ssize_t>(bytes) &&
            std::memcmp(stored.data(), scratch.data(), bytes) == 0) {
            return;
        }
        LOG_WARNING(Service_FS, "RomReadCache {}: contents changed, cache reset", key);
        std::fill(present.begin(), present.end(), 0);
        stored_bytes = 0;
        if (::ftruncate(map_fd, 0) != 0 || ::fsync(map_fd) != 0 ||
            ::ftruncate(map_fd, static_cast<off_t>(present.size())) != 0 ||
            ::ftruncate(bin_fd, 0) != 0) {
            enabled = false;
            return;
        }
    }
    if (CanStore()) {
        Store(scratch.data(), 0, 1);
    }
}
#endif

std::shared_ptr<RomReadCache> RomReadCache::Get(const std::string& path, u64 size) {
#ifdef __ANDROID__
    if (size < MinRomSize || !Common::FS::Android::IsContentUri(path)) {
        return nullptr;
    }
    std::scoped_lock lk{registry_mutex};
    auto& entry = registry[path];
    if (auto cache = entry.lock(); cache && cache->rom_size == size) {
        return cache;
    }

    const auto dir = Common::FS::GetEdenPathString(Common::FS::EdenPath::CacheDir) + "/romcache";
    std::error_code ec;
    std::filesystem::create_directories(dir, ec);
    const auto key = std::format("{:016x}_{:x}_4k", std::hash<std::string>{}(path), size);
    if (FreeSpace(dir) < EvictTarget) {
        std::set<std::string> keep{key};
        for (const auto& [other_path, other] : registry) {
            if (const auto open = other.lock()) {
                keep.insert(open->key);
            }
        }
        Evict(dir, keep);
    }

    std::shared_ptr<RomReadCache> cache{new RomReadCache(dir, key, size)};
    if (!cache->valid) {
        return nullptr;
    }
    entry = cache;
    StartFlusher();
    return cache;
#else
    return nullptr;
#endif
}

#ifndef __ANDROID__
RomReadCache::~RomReadCache() = default;
#endif

std::size_t RomReadCache::Read(u8* data, std::size_t length, std::size_t offset,
                               const Source& source) {
#ifdef __ANDROID__
    std::scoped_lock lk{mutex};
    if (!verified) {
        verified = true;
        Verify(source);
    }
    if (!enabled || length == 0 || offset >= rom_size) {
        return source(data, length, offset);
    }
    const u64 end = std::min<u64>(static_cast<u64>(offset) + length, rom_size);
    const std::size_t last = static_cast<std::size_t>((end - 1) / BlockSize) + 1;
    std::size_t block = offset / BlockSize;
    while (block < last) {
        const bool stored = present[block] != 0;
        std::size_t run_end = block + 1;
        while (run_end < last && (present[run_end] != 0) == stored) {
            ++run_end;
        }
        const u64 start = std::max<u64>(block * BlockSize, offset);
        const u64 stop = std::min<u64>(run_end * BlockSize, end);
        u8* const dest = data + (start - offset);
        const bool ok = stored ? ReadStored(dest, stop - start, start)
                               : Fill(dest, block, run_end, start, stop, source);
        if (!ok) {
            const std::size_t done = start - offset;
            return done + source(dest, length - done, start);
        }
        block = run_end;
    }
    return end - offset;
#else
    return source(data, length, offset);
#endif
}

} // namespace FileSys
