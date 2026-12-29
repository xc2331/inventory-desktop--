#include "collector_store.h"
#include <winsqlite/winsqlite3.h>
#include <windows.h>
#include <stdexcept>
#include <utility>
#include <vector>

namespace lifelog {
namespace {
void check(int rc, sqlite3* db) { if (rc != SQLITE_OK && rc != SQLITE_DONE && rc != SQLITE_ROW) throw std::runtime_error(db ? sqlite3_errmsg(db) : "SQLite error"); }
void exec(sqlite3* db, const char* sql) { check(sqlite3_exec(db, sql, nullptr, nullptr, nullptr), db); }
class Statement {
 public:
  Statement(sqlite3* db, const char* sql) : db_(db) { check(sqlite3_prepare_v2(db, sql, -1, &stmt_, nullptr), db); }
  ~Statement() { sqlite3_finalize(stmt_); }
  void text(int n, const std::string& s) { check(sqlite3_bind_text(stmt_, n, s.c_str(), static_cast<int>(s.size()), SQLITE_TRANSIENT), db_); }
  void nullableText(int n, const std::string& s) { if (s.empty()) check(sqlite3_bind_null(stmt_, n), db_); else text(n,s); }
  void integer(int n, std::int64_t v) { check(sqlite3_bind_int64(stmt_,n,v),db_); }
  void nullableInt(int n, const std::optional<std::int64_t>& v) { if (v) integer(n,*v); else check(sqlite3_bind_null(stmt_,n),db_); }
  int step() { int rc = sqlite3_step(stmt_); check(rc,db_); return rc; }
  sqlite3_stmt* get() { return stmt_; }
 private: sqlite3* db_; sqlite3_stmt* stmt_ = nullptr;
};
class Transaction {
 public:
  explicit Transaction(sqlite3* db) : db_(db) { exec(db_, "BEGIN IMMEDIATE"); }
  ~Transaction() { if (!committed_) sqlite3_exec(db_, "ROLLBACK", nullptr, nullptr, nullptr); }
  void commit() { exec(db_, "COMMIT"); committed_ = true; }
 private: sqlite3* db_; bool committed_ = false;
};
bool validState(const std::string& s) { return s=="active" || s=="idle" || s=="locked" || s=="sleep" || s=="paused" || s=="unknown"; }
std::string stateFingerprint(const StateTransition& s) {
  auto part = [](const std::string& value) { return std::to_string(value.size()) + ":" + value; };
  return part(s.state) + part(s.source) + part(s.previousState) + part(std::to_string(s.ts)) + part(std::to_string(s.stateSince))
    + part(s.awaySince ? std::to_string(*s.awaySince) : "null") + part(s.idleSeconds ? std::to_string(*s.idleSeconds) : "null");
}
std::string fileFingerprint(const FileActivity& f) {
  auto part=[](const std::string& value){return std::to_string(value.size())+":"+value;};
  return part(f.sessionId)+part(f.action)+part(f.filePath)+part(f.relativePath)+part(f.fileName)+part(f.ext)+part(f.projectRoot)+part(f.projectName)+part(f.reason)+part(std::to_string(f.ts))+part(std::to_string(f.updatedAt))+part(std::to_string(f.eventCount));
}
void meta(sqlite3* db, const char* key, const std::string& value, std::int64_t now) {
  Statement s(db,"INSERT INTO lifelog_state_meta(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at");
  s.text(1,key);s.text(2,value);s.integer(3,now);s.step();
}
void requireRunningSession(sqlite3* db,const std::string& id) {
  Statement owner(db,"SELECT 1 FROM lifelog_sessions WHERE session_id=? AND exit_type='running'");owner.text(1,id);
  if(owner.step()!=SQLITE_ROW)throw std::runtime_error("collector session is not running");
}
std::int64_t creationTime(HANDLE process) {
  FILETIME created, exited, kernel, user;
  if (!GetProcessTimes(process,&created,&exited,&kernel,&user)) throw std::runtime_error("cannot inspect collector process");
  ULARGE_INTEGER t; t.LowPart=created.dwLowDateTime; t.HighPart=created.dwHighDateTime;
  return static_cast<std::int64_t>(t.QuadPart);
}
bool ownerAlive(DWORD pid, std::int64_t expectedCreation) {
  HANDLE process=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE,FALSE,pid);
  if (!process) {
    if (GetLastError()==ERROR_INVALID_PARAMETER) return false;
    throw std::runtime_error("cannot verify collector owner");
  }
  std::int64_t actual=0; DWORD wait=WAIT_FAILED;
  try { actual=creationTime(process); wait=WaitForSingleObject(process,0); }
  catch (...) { CloseHandle(process); throw; }
  CloseHandle(process);
  if (wait!=WAIT_OBJECT_0 && wait!=WAIT_TIMEOUT) throw std::runtime_error("cannot verify collector owner state");
  return wait==WAIT_TIMEOUT && actual==expectedCreation;
}
}
CollectorStore::CollectorStore(const std::wstring& databasePath) {
  if (databasePath.empty()) throw std::invalid_argument("database path required");
  int rc = sqlite3_open16(databasePath.c_str(), &db_);
  if (rc != SQLITE_OK) { std::string error = db_ ? sqlite3_errmsg(db_) : "SQLite open failed"; if (db_) sqlite3_close(db_); db_ = nullptr; throw std::runtime_error(error); }
  try {
    check(sqlite3_busy_timeout(db_,30000),db_);
    exec(db_, "PRAGMA journal_mode=WAL");
    exec(db_, R"SQL(
CREATE TABLE IF NOT EXISTS lifelog_sessions(session_id TEXT PRIMARY KEY,started_at INTEGER NOT NULL,ended_at INTEGER,exit_type TEXT NOT NULL DEFAULT 'running',heartbeat_at INTEGER,app_version TEXT,host TEXT,recovered_at INTEGER,created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_lifelog_sessions_started ON lifelog_sessions(started_at);
CREATE INDEX IF NOT EXISTS idx_lifelog_sessions_exit ON lifelog_sessions(exit_type);
CREATE TABLE IF NOT EXISTS lifelog_window_events(id INTEGER PRIMARY KEY AUTOINCREMENT,client_id TEXT NOT NULL UNIQUE,session_id TEXT NOT NULL,window_id INTEGER,app TEXT,pid INTEGER,title TEXT,url TEXT,file_path TEXT,project_path TEXT,state TEXT,source TEXT,quality TEXT,started_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL,ended_at INTEGER,duration_ms INTEGER,end_reason TEXT,observed INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_lifelog_window_session_time ON lifelog_window_events(session_id,started_at);
CREATE INDEX IF NOT EXISTS idx_lifelog_window_started ON lifelog_window_events(started_at);
CREATE INDEX IF NOT EXISTS idx_lifelog_window_app ON lifelog_window_events(app);
CREATE INDEX IF NOT EXISTS idx_lifelog_window_hwnd ON lifelog_window_events(window_id);
CREATE TABLE IF NOT EXISTS lifelog_file_activities(id INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT NOT NULL,window_id INTEGER,ts INTEGER NOT NULL,updated_at INTEGER,action TEXT,file_path TEXT,relative_path TEXT,file_name TEXT,ext TEXT,project_root TEXT,project_name TEXT,git_branch TEXT,git_dirty INTEGER,app TEXT,app_category TEXT,user_likely INTEGER,confidence TEXT,reason TEXT,event_count INTEGER,inferred INTEGER NOT NULL DEFAULT 1,observed INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_lifelog_file_session_ts ON lifelog_file_activities(session_id,ts);
CREATE INDEX IF NOT EXISTS idx_lifelog_file_ts ON lifelog_file_activities(ts);
CREATE INDEX IF NOT EXISTS idx_lifelog_file_project ON lifelog_file_activities(project_name);
CREATE INDEX IF NOT EXISTS idx_lifelog_file_user ON lifelog_file_activities(user_likely);
CREATE TABLE IF NOT EXISTS lifelog_state_events(id INTEGER PRIMARY KEY AUTOINCREMENT,ts INTEGER NOT NULL,state TEXT NOT NULL,state_since INTEGER,away_since INTEGER,idle_seconds INTEGER,source TEXT,previous_state TEXT,created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_lifelog_state_ts ON lifelog_state_events(ts);
CREATE INDEX IF NOT EXISTS idx_lifelog_state_state ON lifelog_state_events(state);
CREATE TABLE IF NOT EXISTS lifelog_state_meta(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lifelog_native_state_ingest(event_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lifelog_native_file_ingest(event_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lifelog_native_session_owners(session_id TEXT PRIMARY KEY,process_id INTEGER NOT NULL,process_created_at INTEGER NOT NULL);
)SQL");
  } catch (...) { sqlite3_close(db_); db_ = nullptr; throw; }
}
CollectorStore::~CollectorStore() { if (db_) sqlite3_close(db_); }
int CollectorStore::recoverAbandonedNativeSessions(std::int64_t now) {
  if (!sessionId_.empty() || now <= 0) throw std::invalid_argument("invalid recovery state");
  Transaction tx(db_);
  Statement rows(db_,"SELECT s.session_id,o.process_id,o.process_created_at FROM lifelog_sessions s LEFT JOIN lifelog_native_session_owners o ON o.session_id=s.session_id WHERE s.exit_type='running'");
  std::vector<std::string> abandoned;
  while (rows.step() == SQLITE_ROW) {
    if (sqlite3_column_type(rows.get(),1)==SQLITE_NULL || sqlite3_column_type(rows.get(),2)==SQLITE_NULL) throw std::runtime_error("running collector has unknown owner");
    auto pid=sqlite3_column_int64(rows.get(),1), created=sqlite3_column_int64(rows.get(),2);
    if (pid<=0 || pid>0xffffffffLL || created<=0 || ownerAlive(static_cast<DWORD>(pid),created)) throw std::runtime_error("collector owner is still active or invalid");
    const auto* id=sqlite3_column_text(rows.get(),0); if (!id) throw std::runtime_error("invalid collector session");
    abandoned.emplace_back(reinterpret_cast<const char*>(id));
  }
  for (const auto& id : abandoned) {
    Statement windows(db_,"UPDATE lifelog_window_events SET ended_at=MAX(started_at,COALESCE(ended_at,last_seen_at,started_at)),duration_ms=MAX(0,MAX(started_at,COALESCE(ended_at,last_seen_at,started_at))-started_at),end_reason=COALESCE(end_reason,'unclean-exit'),updated_at=? WHERE session_id=? AND (ended_at IS NULL OR duration_ms IS NULL OR end_reason IS NULL)");
    windows.integer(1,now);windows.text(2,id);windows.step();
    Statement session(db_,"UPDATE lifelog_sessions SET exit_type='unclean-exit',ended_at=COALESCE((SELECT MAX(COALESCE(w.ended_at,w.last_seen_at,w.started_at)) FROM lifelog_window_events w WHERE w.session_id=lifelog_sessions.session_id),heartbeat_at,started_at),recovered_at=? WHERE session_id=? AND exit_type='running'");
    session.integer(1,now);session.text(2,id);session.step();
  }
  if (!abandoned.empty()) meta(db_,"last_exit","unclean-exit",now);
  tx.commit();return static_cast<int>(abandoned.size());
}
void CollectorStore::startSession(const std::string& sessionId, std::int64_t startedAt) {
  if (!sessionId_.empty() || sessionId.empty() || startedAt <= 0) throw std::invalid_argument("invalid session");
  Transaction tx(db_);
  Statement existing(db_,"SELECT 1 FROM lifelog_sessions WHERE exit_type='running' LIMIT 1");
  if (existing.step() == SQLITE_ROW) throw std::runtime_error("another collector session is still running");
  Statement s(db_,"INSERT INTO lifelog_sessions(session_id,started_at,exit_type,heartbeat_at,app_version,created_at) VALUES(?,?,'running',?,'3.0.0',?)");
  s.text(1,sessionId);s.integer(2,startedAt);s.integer(3,startedAt);s.integer(4,startedAt);s.step();
  Statement owner(db_,"INSERT INTO lifelog_native_session_owners(session_id,process_id,process_created_at) VALUES(?,?,?)");
  owner.text(1,sessionId);owner.integer(2,GetCurrentProcessId());owner.integer(3,creationTime(GetCurrentProcess()));owner.step();
  meta(db_,"last_exit","running",startedAt);meta(db_,"session_start",std::to_string(startedAt),startedAt);meta(db_,"last_stop_ts","0",startedAt);
  tx.commit(); sessionId_ = sessionId; startedAt_ = startedAt;
}
void CollectorStore::writeWindow(const WindowInterval& w) {
  writeWindows(std::vector<WindowInterval>{w});
}
void CollectorStore::writeWindows(const std::vector<WindowInterval>& windows) {
  if (windows.empty()) return;
  if (windows.size() > 200) throw std::invalid_argument("window batch exceeds limit");
  Transaction tx(db_);
  for (const auto& w : windows) writeWindowInTransaction(w);
  tx.commit();
}
void CollectorStore::writeWindowInTransaction(const WindowInterval& w) {
  if (sessionId_.empty() || w.clientId.empty() || w.sessionId != sessionId_ || w.windowId <= 0 || w.pid <= 0 || !validState(w.state) || w.startedAt < startedAt_ || w.lastSeenAt < w.startedAt || (w.endedAt && (*w.endedAt != w.lastSeenAt || w.endReason.empty())) || (!w.endedAt && !w.endReason.empty())) throw std::invalid_argument("invalid observed window interval");
  Statement owner(db_,"SELECT 1 FROM lifelog_sessions WHERE session_id=? AND exit_type='running' AND started_at<=?");
  owner.text(1,w.sessionId);owner.integer(2,w.startedAt);
  if (owner.step() != SQLITE_ROW) throw std::runtime_error("window has no running owner session");
  Statement s(db_,R"SQL(INSERT INTO lifelog_window_events(client_id,session_id,window_id,app,pid,title,state,source,quality,started_at,last_seen_at,ended_at,duration_ms,end_reason,observed,created_at,updated_at)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)
ON CONFLICT(client_id) DO UPDATE SET
 last_seen_at=MAX(lifelog_window_events.last_seen_at,excluded.last_seen_at),
 ended_at=COALESCE(lifelog_window_events.ended_at,excluded.ended_at),
 duration_ms=CASE WHEN lifelog_window_events.ended_at IS NOT NULL THEN lifelog_window_events.duration_ms ELSE excluded.duration_ms END,
 end_reason=COALESCE(lifelog_window_events.end_reason,excluded.end_reason),
 updated_at=MAX(lifelog_window_events.updated_at,excluded.updated_at)
WHERE lifelog_window_events.session_id=excluded.session_id AND lifelog_window_events.window_id=excluded.window_id
 AND lifelog_window_events.started_at=excluded.started_at
 AND lifelog_window_events.pid=excluded.pid AND COALESCE(lifelog_window_events.app,'')=COALESCE(excluded.app,'')
 AND COALESCE(lifelog_window_events.title,'')=COALESCE(excluded.title,'') AND lifelog_window_events.state=excluded.state
 AND (lifelog_window_events.ended_at IS NULL OR excluded.last_seen_at<=lifelog_window_events.ended_at)
 AND (excluded.ended_at IS NULL OR excluded.ended_at>=lifelog_window_events.last_seen_at))SQL");
  s.text(1,w.clientId);s.text(2,w.sessionId);s.integer(3,w.windowId);s.nullableText(4,w.app);s.integer(5,w.pid);s.nullableText(6,w.title);s.text(7,w.state);s.nullableText(8,w.source);s.nullableText(9,w.quality);s.integer(10,w.startedAt);s.integer(11,w.lastSeenAt);s.nullableInt(12,w.endedAt);s.nullableInt(13,w.endedAt ? std::optional<std::int64_t>(*w.endedAt-w.startedAt) : std::nullopt);s.nullableText(14,w.endReason);s.integer(15,w.startedAt);s.integer(16,w.lastSeenAt);s.step();
  if (sqlite3_changes(db_) != 1) throw std::runtime_error("conflicting window interval");
}
void CollectorStore::writeState(const StateTransition& state) {
  if (sessionId_.empty() || state.eventId.empty() || !validState(state.state) || state.ts < startedAt_ || state.stateSince < startedAt_ || state.stateSince > state.ts || (state.awaySince && (*state.awaySince < startedAt_ || *state.awaySince > state.ts)) || (state.idleSeconds && *state.idleSeconds < 0)) throw std::invalid_argument("invalid state transition");
  Transaction tx(db_);
  requireRunningSession(db_,sessionId_);
  const auto fingerprint=stateFingerprint(state);
  Statement dedup(db_,"INSERT OR IGNORE INTO lifelog_native_state_ingest(event_id,fingerprint,created_at) VALUES(?,?,?)");dedup.text(1,state.eventId);dedup.text(2,fingerprint);dedup.integer(3,state.ts);dedup.step();
  if (sqlite3_changes(db_) == 0) {
    Statement prior(db_,"SELECT fingerprint FROM lifelog_native_state_ingest WHERE event_id=?");prior.text(1,state.eventId);
    if (prior.step() != SQLITE_ROW || !sqlite3_column_text(prior.get(),0) || fingerprint != reinterpret_cast<const char*>(sqlite3_column_text(prior.get(),0))) throw std::invalid_argument("conflicting state event id");
    tx.commit(); return;
  }
  Statement last(db_,"SELECT ts,COALESCE(state_since,ts) FROM lifelog_state_events ORDER BY id DESC LIMIT 1");
  if (last.step() == SQLITE_ROW && (state.ts < sqlite3_column_int64(last.get(),0) || state.stateSince < sqlite3_column_int64(last.get(),1))) throw std::invalid_argument("state timestamp regressed");
  Statement s(db_,"INSERT INTO lifelog_state_events(ts,state,state_since,away_since,idle_seconds,source,previous_state,created_at) VALUES(?,?,?,?,?,?,?,?)");
  s.integer(1,state.ts);s.text(2,state.state);s.integer(3,state.stateSince);s.nullableInt(4,state.awaySince);s.nullableInt(5,state.idleSeconds ? std::optional<std::int64_t>(*state.idleSeconds) : std::nullopt);s.nullableText(6,state.source);s.nullableText(7,state.previousState);s.integer(8,state.ts);s.step();tx.commit();
}
void CollectorStore::writeFiles(const std::vector<FileActivity>& files) {
  if (files.empty()) return;
  if (files.size()>200) throw std::invalid_argument("file batch exceeds limit");
  Transaction tx(db_);
  requireRunningSession(db_,sessionId_);
  for (const auto& f:files) {
    if (sessionId_.empty() || f.sessionId!=sessionId_ || f.eventId.empty() || f.filePath.empty() || f.relativePath.empty() || f.ts<startedAt_ || f.updatedAt<f.ts || f.eventCount<1 || (f.action!="create" && f.action!="change" && f.action!="delete")) throw std::invalid_argument("invalid file activity");
    const auto fingerprint=fileFingerprint(f);
    Statement dedup(db_,"INSERT OR IGNORE INTO lifelog_native_file_ingest(event_id,fingerprint,created_at) VALUES(?,?,?)");dedup.text(1,f.eventId);dedup.text(2,fingerprint);dedup.integer(3,f.ts);dedup.step();
    if (sqlite3_changes(db_)==0) {
      Statement prior(db_,"SELECT fingerprint FROM lifelog_native_file_ingest WHERE event_id=?");prior.text(1,f.eventId);
      if(prior.step()!=SQLITE_ROW || !sqlite3_column_text(prior.get(),0) || fingerprint!=reinterpret_cast<const char*>(sqlite3_column_text(prior.get(),0)))throw std::invalid_argument("conflicting file event id");
      continue;
    }
    Statement s(db_,"INSERT INTO lifelog_file_activities(session_id,ts,updated_at,action,file_path,relative_path,file_name,ext,project_root,project_name,user_likely,confidence,reason,event_count,inferred,observed,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,NULL,'unknown',?,?,1,1,?)");
    s.text(1,f.sessionId);s.integer(2,f.ts);s.integer(3,f.updatedAt);s.text(4,f.action);s.text(5,f.filePath);s.text(6,f.relativePath);s.nullableText(7,f.fileName);s.nullableText(8,f.ext);s.nullableText(9,f.projectRoot);s.nullableText(10,f.projectName);s.nullableText(11,f.reason);s.integer(12,f.eventCount);s.integer(13,f.ts);s.step();
  }
  tx.commit();
}
void CollectorStore::heartbeat(const std::string& sessionId, std::int64_t at) {
  if (sessionId_.empty() || sessionId != sessionId_ || at < startedAt_) throw std::invalid_argument("invalid heartbeat");
  Statement s(db_,"UPDATE lifelog_sessions SET heartbeat_at=MAX(heartbeat_at,?) WHERE session_id=? AND exit_type='running'");s.integer(1,at);s.text(2,sessionId);s.step();
  if (sqlite3_changes(db_) != 1) throw std::runtime_error("session is not running");
}
void CollectorStore::closeSession(const std::string& sessionId, std::int64_t at) {
  if (sessionId_.empty() || sessionId != sessionId_ || at < startedAt_) throw std::invalid_argument("invalid session close");
  Transaction tx(db_);
  Statement closeWindows(db_,"UPDATE lifelog_window_events SET ended_at=last_seen_at,duration_ms=MAX(0,last_seen_at-started_at),end_reason='shutdown',updated_at=? WHERE session_id=? AND ended_at IS NULL AND last_seen_at<=?");
  closeWindows.integer(1,at);closeWindows.text(2,sessionId);closeWindows.integer(3,at);closeWindows.step();
  Statement pending(db_,"SELECT 1 FROM lifelog_window_events WHERE session_id=? AND ended_at IS NULL LIMIT 1");pending.text(1,sessionId);
  if (pending.step() == SQLITE_ROW) throw std::runtime_error("window extends beyond session close");
  Statement s(db_,"UPDATE lifelog_sessions SET ended_at=?,exit_type='clean-exit',heartbeat_at=MAX(heartbeat_at,?) WHERE session_id=? AND exit_type='running' AND started_at<=? AND COALESCE(heartbeat_at,started_at)<=?");
  s.integer(1,at);s.integer(2,at);s.text(3,sessionId);s.integer(4,at);s.integer(5,at);s.step();
  if (sqlite3_changes(db_) != 1) throw std::runtime_error("session close conflict");
  meta(db_,"last_stop_ts",std::to_string(at),at);meta(db_,"last_stop_reason","clean",at);meta(db_,"last_exit","clean",at);tx.commit();sessionId_.clear();startedAt_=0;
}
}  // namespace lifelog
