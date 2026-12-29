// 12-A isolated prototype. It records only a specifically identified test window.
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <cstdio>
#include <cstdlib>
#include <share.h>
#include <string>

namespace {
DWORD fixturePid = 0;
FILE* output = nullptr;
HWND messageWindow = nullptr;
unsigned count = 0;
const wchar_t* fixturePrefix = L"LifeLog 12A Fixture";

long long nowMs() {
  FILETIME f; GetSystemTimeAsFileTime(&f); ULARGE_INTEGER u;
  u.LowPart = f.dwLowDateTime; u.HighPart = f.dwHighDateTime;
  return static_cast<long long>(u.QuadPart / 10000ULL - 11644473600000ULL);
}
std::string utf8(const wchar_t* s) {
  int n = WideCharToMultiByte(CP_UTF8, 0, s, -1, nullptr, 0, nullptr, nullptr);
  if (n <= 1) return {};
  std::string r(static_cast<size_t>(n), '\0');
  WideCharToMultiByte(CP_UTF8, 0, s, -1, r.data(), n, nullptr, nullptr);
  r.pop_back(); return r;
}
std::string escape(const std::string& s) {
  std::string r;
  for (unsigned char c : s) {
    if (c == '"' || c == '\\') { r.push_back('\\'); r.push_back(static_cast<char>(c)); }
    else if (c >= 32) r.push_back(static_cast<char>(c));
  }
  return r;
}
void record(HWND hwnd, const char* kind) {
  DWORD pid = 0; GetWindowThreadProcessId(hwnd, &pid);
  if (pid != fixturePid || hwnd != GetForegroundWindow()) return;
  wchar_t title[512] = {}; GetWindowTextW(hwnd, title, 512);
  if (wcsncmp(title, fixturePrefix, wcslen(fixturePrefix)) != 0) return;
  LASTINPUTINFO input = {sizeof(input), 0};
  unsigned idle = GetLastInputInfo(&input) ? (GetTickCount() - input.dwTime) / 1000 : 0;
  auto text = escape(utf8(title));
  std::fprintf(output, "{\"type\":\"%s\",\"ts\":%lld,\"pid\":%lu,\"hwnd\":%llu,\"title\":\"%s\",\"idleSeconds\":%u}\n",
    kind, nowMs(), static_cast<unsigned long>(pid), reinterpret_cast<unsigned long long>(hwnd), text.c_str(), idle);
  std::fflush(output); ++count;
}
void CALLBACK hook(HWINEVENTHOOK, DWORD event, HWND hwnd, LONG object, LONG child, DWORD, DWORD) {
  if (!hwnd || child != CHILDID_SELF || object != OBJID_WINDOW) return;
  record(hwnd, event == EVENT_SYSTEM_FOREGROUND ? "foreground" : "title");
}
LRESULT CALLBACK wndproc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == WM_TIMER) { PostQuitMessage(0); return 0; }
  return DefWindowProcW(h, msg, wp, lp);
}
}
int wmain(int argc, wchar_t** argv) {
  if (argc != 4) { std::fprintf(stderr, "usage: native-window PID OUTPUT SECONDS\n"); return 2; }
  fixturePid = wcstoul(argv[1], nullptr, 10);
  unsigned seconds = wcstoul(argv[3], nullptr, 10);
  if (!fixturePid || !seconds || seconds > 600) return 2;
  output = _wfsopen(argv[2], L"ab", _SH_DENYNO);
  if (!output) return 2;
  WNDCLASSW wc = {}; wc.lpfnWndProc = wndproc; wc.hInstance = GetModuleHandleW(nullptr); wc.lpszClassName = L"LifeLog12APrototype";
  if (!RegisterClassW(&wc)) return 3;
  messageWindow = CreateWindowW(wc.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, wc.hInstance, nullptr);
  if (!messageWindow) return 3;
  auto fg = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, nullptr, hook, 0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
  auto title = SetWinEventHook(EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_NAMECHANGE, nullptr, hook, fixturePid, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
  if (!fg || !title) return 4;
  record(GetForegroundWindow(), "initial");
  SetTimer(messageWindow, 1, seconds * 1000, nullptr);
  MSG m; while (GetMessageW(&m, nullptr, 0, 0) > 0) { TranslateMessage(&m); DispatchMessageW(&m); }
  UnhookWinEvent(fg); UnhookWinEvent(title); DestroyWindow(messageWindow); std::fclose(output);
  std::fprintf(stderr, "fixture events=%u\n", count); return 0;
}
