#pragma once
#include "collector_store.h"
#include <deque>
#include <mutex>
#include <vector>

namespace lifelog {
// Bounded, thread-safe queue between filesystem callbacks and SQLite. A batch
// remains accounted for until commit or rollback; failures never discard it.
class FileBuffer {
 public:
  explicit FileBuffer(std::size_t limit=2000,std::int64_t debounceMs=500);
  bool push(const FileActivity& event);
  std::vector<FileActivity> beginBatch(std::size_t max=200);
  bool commitBatch();
  bool rollbackBatch();
  std::size_t pending() const;
 private:
  const std::size_t limit_;
  const std::int64_t debounceMs_;
  mutable std::mutex mutex_;
  std::deque<FileActivity> queued_;
  std::vector<FileActivity> inFlight_;
};
}  // namespace lifelog
