#include "activity_gate.h"
#include <algorithm>

namespace lifelog {
namespace {
bool away(Activity s) { return s == Activity::Idle || s == Activity::Locked || s == Activity::Sleeping || s == Activity::Paused; }
}
ActivityGate::ActivityGate(std::int64_t startedAt, std::uint32_t idleThresholdSeconds)
  : startedAt_(startedAt), lastUpdate_(startedAt), threshold_(std::max<std::uint32_t>(1, idleThresholdSeconds)) {
  snapshot_.since = startedAt;
}
bool ActivityGate::validTime(std::int64_t now) const { return now >= lastUpdate_; }
bool ActivityGate::observe(std::int64_t now, std::optional<std::uint32_t> idleSeconds) {
  if (!validTime(now)) return false;
  snapshot_.idleSeconds = idleSeconds;
  return update(now, true);
}
bool ActivityGate::setLocked(std::int64_t now, bool locked) {
  if (!validTime(now)) return false;
  if (locked_ == locked) { lastUpdate_ = now; return false; }
  locked_ = locked;
  // A fresh input check is required before assuming activity after unlock.
  if (!locked) snapshot_.idleSeconds.reset();
  return update(now, false);
}
bool ActivityGate::setSleeping(std::int64_t now, bool sleeping) {
  if (!validTime(now)) return false;
  if (sleeping_ == sleeping) { lastUpdate_ = now; return false; }
  sleeping_ = sleeping;
  if (!sleeping) snapshot_.idleSeconds.reset();
  return update(now, false);
}
bool ActivityGate::setPaused(std::int64_t now, bool paused) {
  if (!validTime(now)) return false;
  if (paused_ == paused) { lastUpdate_ = now; return false; }
  paused_ = paused;
  if (!paused) snapshot_.idleSeconds.reset();
  return update(now, false);
}
bool ActivityGate::update(std::int64_t now, bool fromInput) {
  lastUpdate_ = now;
  Activity next = Activity::Unknown;
  if (paused_) next = Activity::Paused;
  else if (sleeping_) next = Activity::Sleeping;
  else if (locked_) next = Activity::Locked;
  else if (snapshot_.idleSeconds) next = *snapshot_.idleSeconds >= threshold_ ? Activity::Idle : Activity::Active;
  const bool changed = next != snapshot_.state;
  if (changed) {
    const auto previous = snapshot_.state;
    auto since = now;
    if (fromInput && snapshot_.idleSeconds && (next == Activity::Active || next == Activity::Idle)) {
      const auto idleMs = static_cast<std::int64_t>(*snapshot_.idleSeconds) * 1000;
      since = std::max(startedAt_, std::max(snapshot_.since, now - idleMs));
      since = std::min(since, now);
    }
    if (away(next)) {
      if (!away(previous) || !snapshot_.awaySince) snapshot_.awaySince = since;
    } else snapshot_.awaySince.reset();
    snapshot_.state = next; snapshot_.since = since;
  }
  snapshot_.suspended = next == Activity::Locked || next == Activity::Sleeping || next == Activity::Paused;
  return changed;
}
const char* activityName(Activity value) {
  switch (value) {
    case Activity::Active: return "active";
    case Activity::Idle: return "idle";
    case Activity::Locked: return "locked";
    case Activity::Sleeping: return "sleep";
    case Activity::Paused: return "paused";
    default: return "unknown";
  }
}
}  // namespace lifelog
