#pragma once
#include "activity_gate.h"
#include "window_timeline.h"
#include <functional>
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

namespace lifelog {
// Runs on the owning Win32 message-loop thread. Hook callbacks only enqueue a
// message; foreground verification and metadata reads happen outside the hook.
class WindowCollectorWin32 {
 public:
  using Sample = std::function<void(const WindowObservation&)>;
  using Gap = std::function<void(const std::string&)>;
  WindowCollectorWin32(Sample sample, Gap gap);
  ~WindowCollectorWin32();
  WindowCollectorWin32(const WindowCollectorWin32&) = delete;
  WindowCollectorWin32& operator=(const WindowCollectorWin32&) = delete;
  bool start();
  void stop();
  void setActivity(const ActivitySnapshot& state);
 private:
  static LRESULT CALLBACK windowProc(HWND, UINT, WPARAM, LPARAM);
  static void CALLBACK eventProc(HWINEVENTHOOK,DWORD,HWND,LONG,LONG,DWORD,DWORD);
  LRESULT message(UINT,WPARAM,LPARAM);
  void sample(const char* source);
  void gap(const char* reason);
  Sample sample_; Gap gap_; HWND window_=nullptr;
  HWINEVENTHOOK foreground_=nullptr, title_=nullptr;
  ActivitySnapshot state_;
  ULONGLONG lastForeground_=0,lastTitle_=0;
  bool started_=false;
};
}  // namespace lifelog
