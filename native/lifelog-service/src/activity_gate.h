#pragma once
#include <cstdint>
#include <optional>

namespace lifelog {
enum class Activity { Unknown, Active, Idle, Locked, Sleeping, Paused };
struct ActivitySnapshot {
  Activity state = Activity::Unknown;
  std::int64_t since = 0;
  std::optional<std::int64_t> awaySince;
  std::optional<std::uint32_t> idleSeconds;
  bool suspended = false;
};

// State math is platform independent so transitions can be tested without
// changing the real session, lock state, or power state of the user's computer.
class ActivityGate {
 public:
  explicit ActivityGate(std::int64_t startedAt, std::uint32_t idleThresholdSeconds = 180);
  bool observe(std::int64_t now, std::optional<std::uint32_t> idleSeconds);
  bool setLocked(std::int64_t now, bool locked);
  bool setSleeping(std::int64_t now, bool sleeping);
  bool setPaused(std::int64_t now, bool paused);
  const ActivitySnapshot& snapshot() const { return snapshot_; }
 private:
  bool update(std::int64_t now, bool fromInput);
  bool validTime(std::int64_t now) const;
  std::int64_t startedAt_, lastUpdate_;
  std::uint32_t threshold_;
  bool locked_ = false, sleeping_ = false, paused_ = false;
  ActivitySnapshot snapshot_;
};
const char* activityName(Activity value);
}  // namespace lifelog
