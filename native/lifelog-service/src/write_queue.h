#pragma once
#include "collector_store.h"
#include <deque>
#include <mutex>
#include <variant>
#include <vector>

namespace lifelog {
using WriteOperation=std::variant<WindowInterval,StateTransition>;
// Ordered, bounded handoff between Win32 callbacks and the SQLite writer.
// The queue keeps failed in-flight batches and exposes overflow to its host.
class WriteQueue {
 public:
  explicit WriteQueue(std::size_t limit=2000);
  bool pushState(const StateTransition& state);
  bool pushWindows(const std::vector<WindowInterval>& windows);
  bool flush(CollectorStore& store,std::size_t maxBatch=200);
  std::size_t pending() const;
 private:
  const std::size_t limit_;
  mutable std::mutex mutex_;
  std::deque<WriteOperation> queued_;
  std::vector<WriteOperation> inFlight_;
};
}  // namespace lifelog
