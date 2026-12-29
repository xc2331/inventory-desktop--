#include "../../../native/lifelog-service/src/collector_store.h"
#include <cassert>
#include <cstdio>
#include <exception>
using namespace lifelog;
int wmain(int argc, wchar_t** argv) {
  if (argc != 2) return 2;
  constexpr std::int64_t start = 1700000000000LL;
  try {
    CollectorStore store(argv[1]); store.startSession("native-fixture",start);
    bool blocked = false;
    try { CollectorStore other(argv[1]); other.recoverAbandonedNativeSessions(start+1); } catch (const std::exception&) { blocked=true; }
    assert(blocked);
    StateTransition active; active.eventId="state-1";active.state="active";active.source="native";active.ts=start;active.stateSince=start;active.idleSeconds=0;
    store.writeState(active);store.writeState(active);
    auto conflictingState=active;conflictingState.state="unknown";bool stateConflict=false;try{store.writeState(conflictingState);}catch(const std::exception&){stateConflict=true;}assert(stateConflict);
    WindowInterval w;w.clientId="window-1";w.sessionId="native-fixture";w.windowId=42;w.pid=10;w.app="Fixture";w.title="Fixture document";w.state="active";w.source="native";w.quality="high";w.startedAt=start;w.lastSeenAt=start+2000;
    store.writeWindow(w);auto wrongTitle=w;wrongTitle.title="other";bool titleConflict=false;try{store.writeWindow(wrongTitle);}catch(const std::exception&){titleConflict=true;}assert(titleConflict);
    w.lastSeenAt=start+4000;w.endedAt=start+4000;w.endReason="state:idle";store.writeWindow(w);store.writeWindow(w);
    w.lastSeenAt=start+5000;w.endedAt=start+5000;bool conflict=false;try{store.writeWindow(w);}catch(const std::exception&){conflict=true;}assert(conflict);
    StateTransition idle;idle.eventId="state-2";idle.state="idle";idle.source="native";idle.previousState="active";idle.ts=start+4000;idle.stateSince=start+4000;idle.awaySince=start+4000;idle.idleSeconds=180;
    store.writeState(idle);
    StateTransition retry=idle;retry.eventId="state-3";retry.ts=start+3000;retry.stateSince=start+3000;bool regressed=false;try{store.writeState(retry);}catch(const std::exception&){regressed=true;}assert(regressed);
    retry.ts=start+5000;retry.stateSince=start+4000;store.writeState(retry);
    FileActivity file;file.eventId="file-1";file.sessionId="native-fixture";file.action="change";file.filePath="C:\\fixture\\test.txt";file.relativePath="test.txt";file.fileName="test.txt";file.reason="native-observed";file.ts=start+3000;file.updatedAt=start+3100;file.eventCount=2;
    store.writeFiles({file,file});auto fileConflict=file;fileConflict.filePath="C:\\fixture\\other.txt";bool duplicateConflict=false;try{store.writeFiles({fileConflict});}catch(const std::exception&){duplicateConflict=true;}assert(duplicateConflict);
    auto fileGood=file;fileGood.eventId="file-rollback";auto fileBad=file;fileBad.eventId="file-invalid";fileBad.action="invented";bool fileBatchFailed=false;try{store.writeFiles({fileGood,fileBad});}catch(const std::exception&){fileBatchFailed=true;}assert(fileBatchFailed);
    WindowInterval batchItem=w;batchItem.clientId="must-rollback";batchItem.lastSeenAt=start+4000;batchItem.endedAt=start+4000;
    auto badBatchItem=batchItem;badBatchItem.clientId="bad";badBatchItem.pid=0;
    bool batchFailed=false;try{store.writeWindows({batchItem,badBatchItem});}catch(const std::exception&){batchFailed=true;}assert(batchFailed);
    WindowInterval second;second.clientId="window-2";second.sessionId="native-fixture";second.windowId=43;second.pid=10;second.app="Fixture";second.state="idle";second.source="native";second.quality="high";second.startedAt=start+4500;second.lastSeenAt=start+5000;
    store.writeWindow(second);store.heartbeat("native-fixture",start+5500);store.closeSession("native-fixture",start+6000);
    bool closed=false;try{store.writeWindow(second);}catch(const std::exception&){closed=true;}assert(closed);
    std::puts("PASS native SQLite store session ownership, state deduplication and bounded window intervals");
    return 0;
  } catch(const std::exception& e) { std::fprintf(stderr,"store test failed: %s\n",e.what()); return 1; }
}
