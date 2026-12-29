// LifeLog 窗口事件辅助进程（Win32 SetWinEventHook）
// 协议：stdin/stdout 每行一个 JSON（JSONL）；stderr 只输出诊断日志。
// stdout 消息：
//   {"type":"hello","proto":1,"pid":<exe pid>,"arch":"x64","ts":<ms>}
//   {"type":"event","kind":"foreground"|"title","hwnd":<n>,"pid":<n>,"ts":<epoch ms>,"n":<seq>}
//   {"type":"heartbeat","ts":<ms>,"queued":<n>,"dropped":<n>,"events":<n>}
//   {"type":"pong","n":<echo>,"ts":<ms>}
//   {"type":"bye","reason":"shutdown"|"stdin-eof","ts":<ms>}
// stdin 命令：
//   {"cmd":"ping","n":1}
//   {"cmd":"shutdown"}
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <cstdio>
#include <cstdarg>
#include <cstring>
#include <string>
#include <deque>
#include <mutex>
#include <atomic>
#include <vector>

namespace {

const UINT WM_APP_EVENT = WM_APP + 1;
const UINT WM_APP_PING = WM_APP + 2;
const UINT WM_APP_QUIT = WM_APP + 3;
const size_t kMaxQueue = 512;

struct EventItem {
  int kind;  // 0 = foreground, 1 = title change
  unsigned long long hwnd;
  unsigned long long pid;
  long long ts;
};

std::mutex g_mu;
std::deque<EventItem> g_queue;
std::atomic<unsigned long> g_dropped{0};
std::atomic<unsigned long> g_emitted{0};
std::atomic<unsigned long> g_seq{0};
std::atomic<long long> g_pingEcho{0};

HWND g_msgWnd = nullptr;
bool g_verbose = false;

// 去重状态只由窗口事件回调所在线程（本进程主线程）访问
long long g_lastFgHwnd = 0;
long long g_lastFgTs = 0;
long long g_lastTitleHwnd = 0;
long long g_lastTitleTs = 0;


// ---------- 基础工具 ----------

long long NowMs() {
  FILETIME ft;
  GetSystemTimePreciseAsFileTime(&ft);
  ULARGE_INTEGER u;
  u.LowPart = ft.dwLowDateTime;
  u.HighPart = ft.dwHighDateTime;
  // FILETIME 为 1601 年起的 100ns 计数；换算为 1970 起的毫秒
  return static_cast<long long>(u.QuadPart / 10000ULL) - 11644473600000LL;
}

void OutLine(const char* fmt, ...) {
  char buf[512];
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  if (n <= 0) return;
  if (n > static_cast<int>(sizeof(buf)) - 2) n = static_cast<int>(sizeof(buf)) - 2;
  fwrite(buf, 1, static_cast<size_t>(n), stdout);
  fputc('\n', stdout);
  fflush(stdout);
}

void ErrLog(const char* fmt, ...) {
  char buf[1024];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  fprintf(stderr, "[win-event] %s\n", buf);
  fflush(stderr);
}

// ---------- 事件回调：只做最轻量的过滤与投递，不做 I/O ----------

void CALLBACK WinEventProc(HWINEVENTHOOK, DWORD event, HWND hwnd, LONG idObject,
                           LONG idChild, DWORD, DWORD) {
  if (idChild != CHILDID_SELF) return;
  if (idObject != OBJID_WINDOW) return;  // 只要顶层窗口自身的通知
  if (!hwnd) return;

  const long long now = NowMs();
  EventItem item;
  item.hwnd = reinterpret_cast<unsigned long long>(hwnd);
  item.ts = now;

  if (event == EVENT_SYSTEM_FOREGROUND) {
    if (g_lastFgHwnd == static_cast<long long>(item.hwnd) && now - g_lastFgTs < 120) return;
    g_lastFgHwnd = static_cast<long long>(item.hwnd);
    g_lastFgTs = now;
    item.kind = 0;
  } else if (event == EVENT_OBJECT_NAMECHANGE) {
    HWND fg = GetForegroundWindow();
    if (!fg) return;
    if (hwnd != fg && GetAncestor(hwnd, GA_ROOT) != fg) return;  // 只关心前台窗口的标题变化
    if (g_lastTitleHwnd == static_cast<long long>(item.hwnd) && now - g_lastTitleTs < 200) return;
    g_lastTitleHwnd = static_cast<long long>(item.hwnd);
    g_lastTitleTs = now;
    item.kind = 1;
  } else {
    return;
  }

  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  item.pid = pid;

  {
    std::lock_guard<std::mutex> lock(g_mu);
    if (g_queue.size() >= kMaxQueue) {
      g_queue.pop_front();
      g_dropped.fetch_add(1);
    }
    g_queue.push_back(item);
  }
  if (g_msgWnd) PostMessageW(g_msgWnd, WM_APP_EVENT, 0, 0);
}

// ---------- 队列排空：唯一写 stdout 事件的位置（主线程） ----------

void DrainQueue() {
  std::deque<EventItem> batch;
  {
    std::lock_guard<std::mutex> lock(g_mu);
    batch.swap(g_queue);
  }
  for (const EventItem& e : batch) {
    OutLine("{\"type\":\"event\",\"kind\":\"%s\",\"hwnd\":%llu,\"pid\":%llu,\"ts\":%lld,\"n\":%llu}",
            e.kind == 0 ? "foreground" : "title", e.hwnd, e.pid, e.ts,
            static_cast<unsigned long long>(g_seq.fetch_add(1) + 1));
    g_emitted.fetch_add(1);
  }
}

LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_APP_EVENT:
      DrainQueue();
      return 0;
    case WM_APP_PING: {
      long long echo = g_pingEcho.load();
      OutLine("{\"type\":\"pong\",\"n\":%lld,\"ts\":%lld}", echo, NowMs());
      return 0;
    }
    case WM_APP_QUIT:
      PostQuitMessage(0);
      return 0;
    case WM_TIMER: {
      size_t queued;
      {
        std::lock_guard<std::mutex> lock(g_mu);
        queued = g_queue.size();
      }
      OutLine("{\"type\":\"heartbeat\",\"ts\":%lld,\"queued\":%zu,\"dropped\":%lu,\"events\":%lu}",
              NowMs(), queued, static_cast<unsigned long>(g_dropped.load()),
              static_cast<unsigned long>(g_emitted.load()));
      return 0;
    }
    case WM_CLOSE:
      PostQuitMessage(0);
      return 0;
    default:
      break;
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

// ---------- stdin 命令解析（极简 JSON 取值，避免额外依赖） ----------

std::string JsonGetRaw(const std::string& s, const char* key) {
  std::string pat = std::string("\"") + key + "\"";
  size_t p = s.find(pat);
  if (p == std::string::npos) return "";
  p = s.find(':', p + pat.size());
  if (p == std::string::npos) return "";
  ++p;
  while (p < s.size() && (s[p] == ' ' || s[p] == '\t')) ++p;
  size_t start = p;
  if (p < s.size() && s[p] == '"') {
    ++start;
    size_t end = s.find('"', start);
    if (end == std::string::npos) return "";
    return s.substr(start, end - start);
  }
  size_t end = start;
  while (end < s.size() && s[end] != ',' && s[end] != '}' && s[end] != ' ') ++end;
  return s.substr(start, end - start);
}

void HandleCommand(const std::string& line) {
  const std::string cmd = JsonGetRaw(line, "cmd");
  if (cmd.empty()) {
    if (g_verbose) ErrLog("ignore malformed line (%zu bytes)", line.size());
    return;
  }
  if (cmd == "ping") {
    const std::string n = JsonGetRaw(line, "n");
    g_pingEcho.store(n.empty() ? 0 : _strtoi64(n.c_str(), nullptr, 10));
    if (g_msgWnd) PostMessageW(g_msgWnd, WM_APP_PING, 0, 0);
    return;
  }
  if (cmd == "shutdown") {
    ErrLog("shutdown command received");
    if (g_msgWnd) PostMessageW(g_msgWnd, WM_APP_QUIT, 0, 0);
    return;
  }
  if (g_verbose) ErrLog("unknown cmd: %s", cmd.c_str());
}

DWORD WINAPI StdinThread(LPVOID) {
  HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
  if (hIn == INVALID_HANDLE_VALUE || hIn == nullptr) {
    ErrLog("stdin unavailable");
    if (g_msgWnd) PostMessageW(g_msgWnd, WM_APP_QUIT, 0, 0);
    return 0;
  }
  std::string buf;
  char chunk[4096];
  for (;;) {
    DWORD read = 0;
    if (!ReadFile(hIn, chunk, sizeof(chunk), &read, nullptr) || read == 0) {
      ErrLog("stdin closed (read=%lu err=%lu)", read, GetLastError());
      if (g_msgWnd) PostMessageW(g_msgWnd, WM_APP_QUIT, 0, 0);
      return 0;
    }
    buf.append(chunk, read);
    size_t pos;
    while ((pos = buf.find('\n')) != std::string::npos) {
      std::string line = buf.substr(0, pos);
      buf.erase(0, pos + 1);
      if (!line.empty() && line.back() == '\r') line.pop_back();
      if (!line.empty()) HandleCommand(line);
    }
    if (buf.size() > 64 * 1024) {  // 防御：异常输入不无限增长
      ErrLog("stdin line too long, dropped %zu bytes", buf.size());
      buf.clear();
    }
  }
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  bool selftest = false;
  for (int i = 1; i < argc; ++i) {
    if (wcscmp(argv[i], L"--verbose") == 0) g_verbose = true;
    if (wcscmp(argv[i], L"--selftest") == 0) selftest = true;
  }

  if (selftest) {
    HWND fg = GetForegroundWindow();
    DWORD pid = 0;
    if (fg) GetWindowThreadProcessId(fg, &pid);
    wprintf(L"win-event selftest ok\nforeground=%p pid=%lu now=%lld\n", fg, pid, NowMs());
    fflush(stdout);
    return 0;
  }

  WNDCLASSEXW wc = {};
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = WndProc;
  wc.hInstance = GetModuleHandleW(nullptr);
  wc.lpszClassName = L"LifeLogWinEventMsgWnd";
  if (!RegisterClassExW(&wc)) {
    ErrLog("RegisterClassExW failed: %lu", GetLastError());
    return 2;
  }
  g_msgWnd = CreateWindowExW(0, wc.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr,
                             wc.hInstance, nullptr);
  if (!g_msgWnd) {
    ErrLog("CreateWindowExW failed: %lu", GetLastError());
    return 3;
  }

  OutLine("{\"type\":\"hello\",\"proto\":1,\"pid\":%lu,\"arch\":\"%s\",\"ts\":%lld}",
          static_cast<unsigned long>(GetCurrentProcessId()),
          sizeof(void*) == 8 ? "x64" : "x86", NowMs());

  HWINEVENTHOOK hookFg = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND,
                                         nullptr, WinEventProc, 0, 0,
                                         WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
  HWINEVENTHOOK hookName = SetWinEventHook(EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_NAMECHANGE,
                                           nullptr, WinEventProc, 0, 0,
                                           WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
  if (!hookFg || !hookName) {
    ErrLog("SetWinEventHook failed: fg=%p name=%p err=%lu", hookFg, hookName, GetLastError());
    OutLine("{\"type\":\"error\",\"reason\":\"hook-failed\",\"ts\":%lld}", NowMs());
    if (hookFg) UnhookWinEvent(hookFg);
    if (hookName) UnhookWinEvent(hookName);
    return 4;
  }
  ErrLog("hooks installed (pid=%lu)", static_cast<unsigned long>(GetCurrentProcessId()));

  SetTimer(g_msgWnd, 1, 5000, nullptr);
  HANDLE stdinThread = CreateThread(nullptr, 0, StdinThread, nullptr, 0, nullptr);

  MSG msg;
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  DrainQueue();
  OutLine("{\"type\":\"bye\",\"reason\":\"shutdown\",\"ts\":%lld}", NowMs());
  if (stdinThread) {
    // 不 join：stdin 线程可能阻塞在 ReadFile，进程退出时由系统回收
    CloseHandle(stdinThread);
  }
  KillTimer(g_msgWnd, 1);
  UnhookWinEvent(hookFg);
  UnhookWinEvent(hookName);
  DestroyWindow(g_msgWnd);
  ErrLog("bye");
  return 0;
}
