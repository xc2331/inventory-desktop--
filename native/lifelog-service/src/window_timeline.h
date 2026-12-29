#pragma once
#include "collector_store.h"
#include <deque>
#include <functional>
#include <optional>
#include <string>
#include <vector>

namespace lifelog {
struct WindowObservation {
  std::int64_t ts = 0, windowId = 0, pid = 0;
  std::string app, title, state, source, quality;
};

// Converts observations to bounded intervals. Nothing is inferred between a
// last observation and a pause, lock, gap, shutdown, or failed sample.
class WindowTimeline {
 public:
  using Sink = std::function<bool(const WindowInterval&)>;
  using BatchSink = std::function<bool(const std::vector<WindowInterval>&)>;
  explicit WindowTimeline(std::string sessionId, std::size_t maxPending = 2000, std::int64_t sampleGapMs = 6000);
  bool observe(const WindowObservation& sample);
  bool suspend(const std::string& reason);
  bool finish();
  std::size_t flush(const Sink& sink);
  std::size_t flushBatch(const BatchSink& sink, std::size_t limit = 200);
  std::size_t pending() const { return pending_.size(); }
 private:
  bool enqueue(const WindowInterval& item);
  bool closeCurrent(const std::string& reason);
  std::string sessionId_;
  std::size_t maxPending_;
  std::int64_t sampleGapMs_;
  std::int64_t lastObservationTs_ = 0;
  std::uint64_t sequence_ = 0;
  std::optional<WindowInterval> current_;
  std::deque<WindowInterval> pending_;
};
}  // namespace lifelog
