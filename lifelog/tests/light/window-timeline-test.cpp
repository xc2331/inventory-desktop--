#include "../../../native/lifelog-service/src/window_timeline.h"
#include <cassert>
#include <cstdio>
#include <vector>
using namespace lifelog;
WindowObservation sample(std::int64_t ts,int hwnd,const char* state,const char* title) {
  WindowObservation s;s.ts=ts;s.windowId=hwnd;s.pid=7;s.app="Fixture";s.title=title;s.state=state;s.source="native";s.quality="high";return s;
}
int main() {
  WindowTimeline timeline("fixture",4,6000);
  assert(timeline.observe(sample(10000,1,"active","A")));
  assert(timeline.observe(sample(12000,1,"active","A")));
  assert(timeline.pending()==1); // heartbeats coalesce
  assert(timeline.observe(sample(14000,2,"active","B")));
  assert(timeline.pending()==2);
  assert(timeline.suspend("state:locked"));
  assert(!timeline.observe(sample(13000,2,"active","B"))); // cannot regress after suspension
  std::vector<WindowInterval> saved;
  assert(timeline.flushBatch([](const std::vector<WindowInterval>&){return false;})==0);
  assert(timeline.pending()==2);
  assert(timeline.flushBatch([&](const std::vector<WindowInterval>& batch){saved=batch;return true;})==2);
  assert(saved[0].startedAt==10000 && saved[0].endedAt==12000);
  assert(saved[1].startedAt==14000 && saved[1].endedAt==14000 && saved[1].endReason=="state:locked");
  assert(timeline.observe(sample(20000,2,"active","B")));
  assert(timeline.observe(sample(28001,2,"active","B"))); // gap is not attributed
  assert(timeline.finish());saved.clear();timeline.flush([&](const WindowInterval& x){saved.push_back(x);return true;});
  assert(saved.size()==2 && saved[0].endReason=="sample-gap" && saved[0].endedAt==20000);
  assert(saved[1].startedAt==28001 && saved[1].endedAt==28001);
  WindowTimeline bounded("bounded",2,6000);
  assert(bounded.observe(sample(10000,1,"active","A")));
  assert(bounded.observe(sample(11000,2,"active","B")));
  assert(!bounded.observe(sample(12000,3,"active","C"))); // no dropped pending events
  assert(bounded.pending()==2);
  std::puts("PASS native window coalescing, boundaries, gaps and bounded retry queue");
}
