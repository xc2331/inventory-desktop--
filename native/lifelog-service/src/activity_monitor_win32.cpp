#define WIN32_LEAN_AND_MEAN
#include "activity_monitor_win32.h"
#include <wtsapi32.h>
#include <utility>

namespace lifelog {
namespace {
constexpr UINT_PTR kTimer = 1;
constexpr UINT kPollMs = 500;
const wchar_t* kClassName = L"LifeLogBackgroundActivityMonitor";
std::int64_t nowMs() {
  FILETIME ft; GetSystemTimePreciseAsFileTime(&ft); ULARGE_INTEGER v;
  v.LowPart = ft.dwLowDateTime; v.HighPart = ft.dwHighDateTime;
  return static_cast<std::int64_t>(v.QuadPart / 10000ULL - 11644473600000ULL);
}
bool interactiveDesktop() {
  HDESK desktop = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
  if (!desktop) return false;
  wchar_t name[256] = {}; DWORD bytes = 0;
  bool ok = GetUserObjectInformationW(desktop, UOI_NAME, name, sizeof(name), &bytes) != FALSE;
  CloseDesktop(desktop);
  return ok && _wcsicmp(name, L"Default") == 0;
}
}
ActivityMonitorWin32::ActivityMonitorWin32(Callback callback, std::uint32_t idleThresholdSeconds)
  : callback_(std::move(callback)), gate_(nowMs(), idleThresholdSeconds) {}
ActivityMonitorWin32::~ActivityMonitorWin32() { stop(); }
bool ActivityMonitorWin32::start() {
  if (window_) return true;
  initial_ = true; sessionLocked_ = false;
  WNDCLASSW wc = {}; wc.lpfnWndProc = windowProc; wc.hInstance = GetModuleHandleW(nullptr); wc.lpszClassName = kClassName;
  if (!RegisterClassW(&wc) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) return false;
  // Hidden top-level window: HWND_MESSAGE windows do not receive broadcasts.
  window_ = CreateWindowW(kClassName, L"", WS_OVERLAPPED, 0, 0, 0, 0, nullptr, nullptr, wc.hInstance, this);
  if (!window_) return false;
  if (!WTSRegisterSessionNotification(window_, NOTIFY_FOR_THIS_SESSION)) { stop(); return false; }
  sessionRegistered_ = true;
  if (!SetTimer(window_, kTimer, kPollMs, nullptr)) { stop(); return false; }
  sample(); initial_ = false;
  if (callback_) { try { callback_(gate_.snapshot(), true); } catch (...) {} }
  return true;
}
void ActivityMonitorWin32::stop() {
  if (!window_) return;
  KillTimer(window_, kTimer);
  if (sessionRegistered_) WTSUnRegisterSessionNotification(window_);
  sessionRegistered_ = false;
  DestroyWindow(window_); window_ = nullptr;
}
void ActivityMonitorWin32::setPaused(bool paused) {
  emit(gate_.setPaused(nowMs(), paused));
  if (!paused) sample();
}
void ActivityMonitorWin32::emit(bool changed) {
  if (changed && !initial_ && callback_) { try { callback_(gate_.snapshot(), false); } catch (...) {} }
}
void ActivityMonitorWin32::sample() {
  emit(gate_.setLocked(nowMs(), sessionLocked_ || !interactiveDesktop()));
  LASTINPUTINFO input = {sizeof(input), 0};
  if (!GetLastInputInfo(&input)) { emit(gate_.observe(nowMs(), std::nullopt)); return; }
  emit(gate_.observe(nowMs(), static_cast<std::uint32_t>((GetTickCount() - input.dwTime) / 1000)));
}
LRESULT CALLBACK ActivityMonitorWin32::windowProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  auto self = reinterpret_cast<ActivityMonitorWin32*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
  if (msg == WM_NCCREATE) {
    self = static_cast<ActivityMonitorWin32*>(reinterpret_cast<CREATESTRUCTW*>(lp)->lpCreateParams);
    self->window_ = hwnd;
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
  }
  return self ? self->message(msg, wp, lp) : DefWindowProcW(hwnd, msg, wp, lp);
}
LRESULT ActivityMonitorWin32::message(UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == WM_TIMER && wp == kTimer) { sample(); return 0; }
  if (msg == WM_WTSSESSION_CHANGE) {
    if (wp == WTS_SESSION_LOCK) { sessionLocked_ = true; emit(gate_.setLocked(nowMs(), true)); }
    else if (wp == WTS_SESSION_UNLOCK) { sessionLocked_ = false; sample(); }
    return 0;
  }
  if (msg == WM_POWERBROADCAST) {
    if (wp == PBT_APMSUSPEND) emit(gate_.setSleeping(nowMs(), true));
    else if (wp == PBT_APMRESUMEAUTOMATIC || wp == PBT_APMRESUMESUSPEND) { emit(gate_.setSleeping(nowMs(), false)); sample(); }
    return TRUE;
  }
  return DefWindowProcW(window_, msg, wp, lp);
}
}  // namespace lifelog
