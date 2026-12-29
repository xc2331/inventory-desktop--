#pragma once
#include "collector_store.h"
#include "file_buffer.h"
#include "file_watcher_win32.h"
#include <atomic>
#include <string>

namespace lifelog {
// One instance per explicitly configured root. File changes remain observed
// facts; this component never infers that the user caused them.
class FileIngest {
 public:
  FileIngest(std::string sessionId,std::size_t maxPending=2000);
  ~FileIngest();
  bool start(const std::wstring& root);
  void stop();
  bool flush(CollectorStore& store);
  std::size_t pending() const { return buffer_.pending(); }
  std::uint64_t overflows() const { return overflows_.load(); }
  bool running() const { return watcher_.running(); }
 private:
  void onChange(const FileChange& event);
  std::string sessionId_;
  std::wstring root_;
  FileBuffer buffer_;
  FileWatcherWin32 watcher_;
  std::atomic<std::uint64_t> overflows_{0};
};
}  // namespace lifelog
