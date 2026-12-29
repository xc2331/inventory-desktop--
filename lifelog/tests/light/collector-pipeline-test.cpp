#include "../../../native/lifelog-service/src/collector_pipeline.h"
#include <cassert>
#include <cstdio>
#include <exception>
using namespace lifelog;
int wmain(int argc,wchar_t** argv){
  if(argc!=2)return 2;constexpr std::int64_t t=1700000000000LL;
  try{
    CollectorStore store(argv[1]);store.startSession("pipeline-fixture",t);CollectorPipeline pipeline(store,"pipeline-fixture");
    StateTransition s;s.eventId="state-active";s.state="active";s.source="native";s.ts=t;s.stateSince=t;assert(pipeline.transition(s));
    WindowObservation w;w.ts=t;w.windowId=1;w.pid=10;w.app="Fixture";w.title="Fixture A";w.state="active";w.source="native";w.quality="high";assert(pipeline.observe(w));
    w.ts=t+2000;assert(pipeline.observe(w));w.ts=t+4000;w.windowId=2;w.title="Fixture B";assert(pipeline.observe(w));
    s.eventId="state-idle";s.state="idle";s.previousState="active";s.ts=t+5000;s.stateSince=t+5000;s.awaySince=t+5000;s.idleSeconds=180;assert(pipeline.transition(s));
    w.ts=t+6000;w.state="idle";assert(pipeline.observe(w));w.ts=t+7000;assert(pipeline.observe(w));assert(pipeline.close(t+8000));
    std::puts("PASS native window timeline and state transitions committed through SQLite pipeline");return 0;
  }catch(const std::exception& e){std::fprintf(stderr,"pipeline test failed: %s\n",e.what());return 1;}
}
