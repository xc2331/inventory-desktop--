#include "../../../native/lifelog-service/src/write_queue.h"
#include <cassert>
#include <cstdio>
#include <exception>
using namespace lifelog;
int wmain(int argc,wchar_t** argv){
  if(argc!=2)return 2;constexpr std::int64_t t=1700000000000LL;
  try{
    CollectorStore store(argv[1]);store.startSession("queue-fixture",t);WriteQueue q(3);
    StateTransition state;state.eventId="q-state";state.state="active";state.ts=t;state.stateSince=t;
    WindowInterval w;w.clientId="q-window";w.sessionId="queue-fixture";w.windowId=1;w.pid=2;w.state="active";w.startedAt=t;w.lastSeenAt=t+2000;w.endedAt=t+2000;w.endReason="shutdown";
    assert(q.pushState(state));assert(q.pushWindows({w}));auto bad=w;bad.clientId="bad";bad.pid=0;assert(q.pushWindows({bad}));assert(!q.pushState(state));
    assert(!q.flush(store));assert(q.pending()==3); // previously committed operations must replay idempotently
    // This separate queue exercises successful ordered replay of the same records.
    WriteQueue retry(3);assert(retry.pushState(state));assert(retry.pushWindows({w}));assert(retry.flush(store));assert(retry.pending()==0);
    store.closeSession("queue-fixture",t+3000);std::puts("PASS native bounded ordered write queue and idempotent retry");return 0;
  }catch(const std::exception& e){std::fprintf(stderr,"write queue test failed: %s\n",e.what());return 1;}
}
