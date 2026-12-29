#include "../../../native/lifelog-service/src/activity_gate.h"
#include <cassert>
#include <cstdio>
using namespace lifelog;
int main() {
  ActivityGate g(1000000, 180);
  assert(g.snapshot().state == Activity::Unknown);
  assert(g.observe(1000000, 0)); assert(g.snapshot().state == Activity::Active);
  assert(!g.setLocked(1000001, false)); assert(g.snapshot().state == Activity::Active);
  assert(!g.setPaused(1000002, false)); assert(g.snapshot().state == Activity::Active);
  assert(!g.observe(1100000, 100));
  assert(g.observe(1180000, 180)); assert(g.snapshot().state == Activity::Idle);
  assert(g.snapshot().since == 1000000); assert(g.snapshot().awaySince == 1000000);
  assert(g.setLocked(1190000, true)); assert(g.snapshot().state == Activity::Locked);
  assert(g.snapshot().awaySince == 1000000); assert(g.snapshot().suspended);
  assert(g.setSleeping(1200000, true)); assert(g.snapshot().state == Activity::Sleeping);
  assert(g.setPaused(1210000, true)); assert(g.snapshot().state == Activity::Paused);
  assert(!g.setSleeping(1220000, false)); assert(g.snapshot().state == Activity::Paused);
  assert(g.setPaused(1230000, false)); assert(g.snapshot().state == Activity::Locked);
  assert(g.setLocked(1240000, false)); assert(g.snapshot().state == Activity::Unknown);
  assert(g.observe(1241000, 1)); assert(g.snapshot().state == Activity::Active);
  assert(!g.snapshot().awaySince); assert(!g.snapshot().suspended);
  assert(!g.setLocked(1200000, true)); assert(g.snapshot().state == Activity::Active);
  assert(g.observe(1242000, std::nullopt)); assert(g.snapshot().state == Activity::Unknown);
  std::puts("PASS native state priority, activity boundaries, pause, lock, sleep and unknown");
}
