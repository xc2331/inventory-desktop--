#pragma once
#include "activity_gate.h"
#include <functional>
#include <windows.h>

namespace lifelog {
// The owning thread must run a Win32 message loop. Callbacks execute on that
// thread; callers should enqueue database work rather than block the callback.
class ActivityMonitorWin32 {
 public:
  using Callback = std::function<void(const ActivitySnapshot&, bool initial)>;
  explicit ActivityMonitorWin32(Callback callback, std::uint32_t idleThresholdSeconds = 180);
  ~ActivityMonitorWin32();
  ActivityMonitorWin32(const ActivityMonitorWin32&) = delete;
  ActivityMonitorWin32& operator=(const ActivityMonitorWin32&) = delete;
  bool start();
  void stop();
  void setPaused(bool paused);
  HWND window() const { return window_; }
  const ActivitySnapshot& snapshot() const { return gate_.snapshot(); }
 private:
  static LRESULT CALLBACK windowProc(HWND, UINT, WPARAM, LPARAM);
  LRESULT message(UINT, WPARAM, LPARAM);
  void sample();
  void emit(bool changed);
  Callback callback_;
  ActivityGate gate_;
  HWND window_ = nullptr;
  bool initial_ = true;
  bool sessionRegistered_ = false;
  bool sessionLocked_ = false;
};
}  // namespace lifelog
