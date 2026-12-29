#include "window_timeline.h"
#include <algorithm>
#include <stdexcept>
#include <utility>

namespace lifelog {
namespace {
bool allowed(const std::string& state) { return state == "active" || state == "idle" || state == "unknown"; }
}
WindowTimeline::WindowTimeline(std::string sessionId, std::size_t maxPending, std::int64_t sampleGapMs)
  : sessionId_(std::move(sessionId)), maxPending_(maxPending), sampleGapMs_(sampleGapMs) {
  if (sessionId_.empty() || maxPending_ < 2 || sampleGapMs_ < 1000) throw std::invalid_argument("invalid window timeline configuration");
}
bool WindowTimeline::enqueue(const WindowInterval& item) {
  if (!pending_.empty() && pending_.back().clientId == item.clientId) { pending_.back() = item; return true; }
  if (pending_.size() >= maxPending_) return false;
  pending_.push_back(item); return true;
}
bool WindowTimeline::closeCurrent(const std::string& reason) {
  if (!current_) return true;
  auto closed = *current_; closed.endedAt = closed.lastSeenAt; closed.endReason = reason;
  if (!enqueue(closed)) return false;
  current_.reset(); return true;
}
bool WindowTimeline::observe(const WindowObservation& s) {
  if (s.ts <= 0 || s.ts < lastObservationTs_ || s.windowId <= 0 || s.pid <= 0 || !allowed(s.state)) return false;
  if (current_ && s.ts < current_->lastSeenAt) return false;
  bool split = false; std::string reason;
  if (current_) {
    if (s.ts - current_->lastSeenAt > sampleGapMs_) { split = true; reason = "sample-gap"; }
    else if (s.state != current_->state) { split = true; reason = "state:" + s.state; }
    else if (s.windowId != current_->windowId || s.pid != current_->pid || s.app != current_->app || s.title != current_->title) {
      split = true; reason = s.title != current_->title ? "title-change" : "window-switch";
    }
  }
  if (split) {
    // Splitting may require both a closing record and a new record. Reject
    // before changing state if the bounded queue cannot hold both.
    const auto extra = (!pending_.empty() && pending_.back().clientId == current_->clientId) ? 1u : 2u;
    if (pending_.size() + extra > maxPending_ || !closeCurrent(reason)) return false;
  }
  if (!current_) {
    if (pending_.size() >= maxPending_) return false;
    WindowInterval w; w.clientId = sessionId_ + ":" + std::to_string(++sequence_); w.sessionId = sessionId_;
    w.windowId=s.windowId;w.pid=s.pid;w.app=s.app;w.title=s.title;w.state=s.state;w.source=s.source;w.quality=s.quality;
    w.startedAt=s.ts;w.lastSeenAt=s.ts;
    if (!enqueue(w)) return false;
    current_ = std::move(w); lastObservationTs_ = s.ts; return true;
  }
  if (s.ts == current_->lastSeenAt) return true;
  auto updated = *current_; updated.lastSeenAt = s.ts;
  if (!enqueue(updated)) return false;
  current_ = std::move(updated); lastObservationTs_ = s.ts; return true;
}
bool WindowTimeline::suspend(const std::string& reason) { return !reason.empty() && closeCurrent(reason); }
bool WindowTimeline::finish() { return closeCurrent("shutdown"); }
std::size_t WindowTimeline::flush(const Sink& sink) {
  if (!sink) return 0;
  std::size_t count = 0;
  while (!pending_.empty()) {
    bool ok = false; try { ok = sink(pending_.front()); } catch (...) { break; }
    if (!ok) break;
    pending_.pop_front(); ++count;
  }
  return count;
}
std::size_t WindowTimeline::flushBatch(const BatchSink& sink, std::size_t limit) {
  if (!sink || !limit || pending_.empty()) return 0;
  const auto n = std::min({limit, pending_.size(), static_cast<std::size_t>(200)});
  std::vector<WindowInterval> batch(pending_.begin(), pending_.begin() + n);
  bool ok = false; try { ok = sink(batch); } catch (...) { return 0; }
  if (!ok) return 0;
  for (std::size_t i = 0; i < n; ++i) pending_.pop_front();
  return n;
}
}  // namespace lifelog
