#include "../../../native/lifelog-service/src/collector_store.h"
#include <cstdio>
#include <cwchar>
#include <exception>
using namespace lifelog;
int wmain(int argc,wchar_t** argv) {
  if(argc!=3)return 2;
  constexpr std::int64_t start=1700000000000LL;
  try {
    CollectorStore store(argv[2]);
    if(std::wcscmp(argv[1],L"crash")==0) {
      store.startSession("abandoned-fixture",start);
      WindowInterval w;w.clientId="crash-window";w.sessionId="abandoned-fixture";w.windowId=42;w.pid=10;w.app="Fixture";w.state="active";w.source="native";w.startedAt=start;w.lastSeenAt=start+2000;
      store.writeWindow(w);store.heartbeat("abandoned-fixture",start+2500);
      return 0; // Simulated unclean exit: the database is closed but no session close is written.
    }
    if(std::wcscmp(argv[1],L"recover")==0) {
      if(store.recoverAbandonedNativeSessions(start+10000)!=1)return 4;
      store.startSession("next-fixture",start+10000);store.closeSession("next-fixture",start+11000);
      std::puts("PASS native abandoned session recovery");return 0;
    }
    return 2;
  } catch(const std::exception& e){std::fprintf(stderr,"recovery test failed: %s\n",e.what());return 1;}
}
