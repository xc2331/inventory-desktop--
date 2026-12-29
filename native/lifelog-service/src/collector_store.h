#pragma once
#include <cstdint>
#include <optional>
#include <string>
#include <vector>
struct sqlite3;

namespace lifelog {
struct WindowInterval {
  std::string clientId, sessionId, app, title, state, source, quality, endReason;
  std::int64_t windowId = 0, pid = 0, startedAt = 0, lastSeenAt = 0;
  std::optional<std::int64_t> endedAt;
};
struct StateTransition {
  std::string eventId, state, source, previousState;
  std::int64_t ts = 0, stateSince = 0;
  std::optional<std::int64_t> awaySince;
  std::optional<int> idleSeconds;
};
struct FileActivity {
  std::string eventId, sessionId, action, filePath, relativePath, fileName, ext, projectRoot, projectName, reason;
  std::int64_t ts = 0, updatedAt = 0;
  int eventCount = 1;
};

// The host must hold the per-database collector ownership lock before using
// this class. It never attempts to recover or terminate another live collector.
class CollectorStore {
 public:
  explicit CollectorStore(const std::wstring& databasePath);
  ~CollectorStore();
  CollectorStore(const CollectorStore&) = delete;
  CollectorStore& operator=(const CollectorStore&) = delete;
  // Call only while holding the external per-database collector ownership lock.
  // An unknown or still-live owner is never recovered automatically.
  int recoverAbandonedNativeSessions(std::int64_t now);
  void startSession(const std::string& sessionId, std::int64_t startedAt);
  void writeWindow(const WindowInterval& window);
  void writeWindows(const std::vector<WindowInterval>& windows);
  void writeState(const StateTransition& state);
  void writeFiles(const std::vector<FileActivity>& files);
  void heartbeat(const std::string& sessionId, std::int64_t observedAt);
  void closeSession(const std::string& sessionId, std::int64_t endedAt);
 private:
  sqlite3* db_ = nullptr;
  void writeWindowInTransaction(const WindowInterval& window);
  std::string sessionId_;
  std::int64_t startedAt_ = 0;
};
}  // namespace lifelog
