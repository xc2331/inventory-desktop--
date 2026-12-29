#include "../../../native/lifelog-service/src/activity_monitor_win32.h"
#include <wtsapi32.h>
#include <cassert>
#include <cstdio>
#include <vector>
using namespace lifelog;
int main() {
  std::vector<Activity> seen;
  ActivityMonitorWin32 monitor([&](const ActivitySnapshot& s, bool){ seen.push_back(s.state); });
  if (!monitor.start()) { std::fputs("activity monitor initialization failed\n", stderr); return 1; }
  assert(!seen.empty());
  monitor.setPaused(true); assert(monitor.snapshot().state == Activity::Paused);
  SendMessageW(monitor.window(), WM_POWERBROADCAST, PBT_APMSUSPEND, 0);
  assert(monitor.snapshot().state == Activity::Paused);
  monitor.setPaused(false); assert(monitor.snapshot().state == Activity::Sleeping);
  SendMessageW(monitor.window(), WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK, 0);
  assert(monitor.snapshot().state == Activity::Sleeping);
  SendMessageW(monitor.window(), WM_POWERBROADCAST, PBT_APMRESUMEAUTOMATIC, 0);
  assert(monitor.snapshot().state == Activity::Locked);
  monitor.stop(); assert(monitor.window() == nullptr);
  std::puts("PASS Win32 monitor lifecycle and simulated session/power messages");
}
