#pragma once
#include <atomic>
#include <cstdint>
#include <functional>
#include <string>
#include <thread>
#include <windows.h>

namespace lifelog {
enum class FileAction { Created, Modified, Deleted, RenameFrom, RenameTo, Overflow, Error };
struct FileChange {
  FileAction action = FileAction::Error;
  std::wstring relativePath;
  std::int64_t observedAt = 0;
  DWORD error = 0;
};
// Watches only an explicitly supplied root. Callbacks run on the watcher
// thread and should enqueue bounded work; they must not call stop() themselves.
class FileWatcherWin32 {
 public:
  using Callback = std::function<void(const FileChange&)>;
  FileWatcherWin32() = default;
  ~FileWatcherWin32();
  FileWatcherWin32(const FileWatcherWin32&) = delete;
  FileWatcherWin32& operator=(const FileWatcherWin32&) = delete;
  bool start(const std::wstring& root, Callback callback);
  void stop();
  bool running() const { return running_.load(); }
 private:
  void run();
  void emit(FileAction action, const std::wstring& path = {}, DWORD error = 0);
  HANDLE directory_ = INVALID_HANDLE_VALUE;
  HANDLE stopEvent_ = nullptr;
  HANDLE readyEvent_ = nullptr;
  std::thread thread_;
  Callback callback_;
  std::atomic<bool> running_{false};
};
const char* fileActionName(FileAction action);
}  // namespace lifelog
