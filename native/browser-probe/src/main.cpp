// LifeLog 浏览器地址栏探测辅助进程（Windows UI Automation）
//
// 定位：独立原生组件，不修改已通过验收的 native/win-event（窗口事件通道）。
//       只读“地址栏”一个控件的值，绝不读取网页正文、Cookie、密码或剪贴板。
//
// 协议：stdin/stdout 每行一个 JSON（JSONL）；stderr 只输出诊断日志。
// stdout 消息：
//   {"type":"hello","proto":1,"pid":<pid>,"arch":"x64","uia":<hr>,"ts":<ms>}
//   {"type":"probe","id":<n>,"hwnd":<n>,"ok":true,"value":"<地址栏原文>","via":"name|automid|top","name":"<控件名>","automId":"<控件ID>","ms":<n>,"ts":<ms>}
//   {"type":"probe","id":<n>,"hwnd":<n>,"ok":false,"reason":"<原因>","ms":<n>,"ts":<ms>}
//   {"type":"pong","n":<echo>,"ts":<ms>}
//   {"type":"bye","reason":"shutdown|stdin-eof|hung","ts":<ms>}
// stdin 命令：
//   {"cmd":"probe","id":1,"hwnd":<n>,"timeoutMs":1200}
//   {"cmd":"ping","n":1}
//   {"cmd":"shutdown"}
//
// 线程模型：
//   主线程   —— 阻塞读 stdin，只做解析与排队，不做 UIA 调用（UIA 可能卡住，绝不能阻塞协议）
//   UIA 线程 —— 独占 COM(MTA) 与 IUIAutomation，串行执行探测
//   看门狗   —— 单次探测超时补发失败回执；长期卡死则自我了断，由 JS 侧重启
//
// 编译：powershell -ExecutionPolicy Bypass -File native/browser-probe/build.ps1
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _WIN32_WINNT 0x0A00

#include <windows.h>
// 注意：UIAutomation.h 里的 MIDL 头用了 `interface` 宏，必须在 objbase.h 之后包含；
// 而 WIN32_LEAN_AND_MEAN 下 windows.h 不会自动带上 objbase.h，顺序不能反。
#include <objbase.h>
#include <UIAutomation.h>
#include <oleacc.h>
#include <cstdio>
#include <cstdarg>
#include <cstring>
#include <cstdlib>
#include <string>
#include <vector>
#include <deque>
#include <mutex>
#include <atomic>
#include <condition_variable>
#include <thread>
#include <algorithm>

namespace {

// ---------- 时间 ----------

long long NowMs() {
  FILETIME ft;
  GetSystemTimePreciseAsFileTime(&ft);
  ULARGE_INTEGER u;
  u.LowPart = ft.dwLowDateTime;
  u.HighPart = ft.dwHighDateTime;
  return static_cast<long long>(u.QuadPart / 10000ULL) - 11644473600000LL;
}

// ---------- 字符串 ----------

std::string WideToUtf8(const std::wstring& w) {
  if (w.empty()) return std::string();
  int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
  if (n <= 0) return std::string();
  std::string s(static_cast<size_t>(n), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), &s[0], n, nullptr, nullptr);
  return s;
}

std::wstring Utf8ToWide(const std::string& s) {
  if (s.empty()) return std::wstring();
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
  if (n <= 0) return std::wstring();
  std::wstring w(static_cast<size_t>(n), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), &w[0], n);
  return w;
}

std::string JsonEscape(const std::string& in) {
  std::string o;
  o.reserve(in.size() + 8);
  for (unsigned char c : in) {
    switch (c) {
      case '"': o += "\\\""; break;
      case '\\': o += "\\\\"; break;
      case '\n': o += "\\n"; break;
      case '\r': o += "\\r"; break;
      case '\t': o += "\\t"; break;
      default:
        if (c < 0x20) {
          char b[8];
          snprintf(b, sizeof(b), "\\u%04x", c);
          o += b;
        } else {
          o += static_cast<char>(c);
        }
    }
  }
  return o;
}

std::string ToLowerAscii(std::string s) {
  for (char& c : s) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return s;
}

std::wstring ToLowerWide(std::wstring s) {
  for (wchar_t& c : s) {
    if (c >= L'A' && c <= L'Z') c = static_cast<wchar_t>(c - L'A' + L'a');
  }
  return s;
}

bool Contains(const std::wstring& hay, const wchar_t* needle) {
  return hay.find(needle) != std::wstring::npos;
}

// ---------- 输出（多线程安全） ----------

std::mutex g_outMu;

void OutRaw(const std::string& line) {
  std::lock_guard<std::mutex> lock(g_outMu);
  fwrite(line.data(), 1, line.size(), stdout);
  fputc('\n', stdout);
  fflush(stdout);
}

bool g_verbose = false;

void ErrLog(const char* fmt, ...) {
  char buf[1024];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  fprintf(stderr, "[browser-probe] %s\n", buf);
  fflush(stderr);
}

void LogV(const char* fmt, ...) {
  if (!g_verbose) return;
  char buf[1024];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  fprintf(stderr, "[browser-probe] %s\n", buf);
  fflush(stderr);
}

// ---------- 极简 JSON 取值（只处理本协议自己产出的扁平对象） ----------

bool FindValuePos(const std::string& s, const char* key, size_t& valuePos) {
  const std::string pat = std::string("\"") + key + "\"";
  size_t p = s.find(pat);
  if (p == std::string::npos) return false;
  size_t q = s.find(':', p + pat.size());
  if (q == std::string::npos) return false;
  size_t v = q + 1;
  while (v < s.size() && (s[v] == ' ' || s[v] == '\t')) ++v;
  valuePos = v;
  return true;
}

bool JsonGetNumber(const std::string& s, const char* key, long long& out) {
  size_t v;
  if (!FindValuePos(s, key, v)) return false;
  char* end = nullptr;
  long long n = _strtoi64(s.c_str() + v, &end, 10);
  if (end == s.c_str() + v) return false;
  out = n;
  return true;
}

bool JsonGetString(const std::string& s, const char* key, std::string& out) {
  size_t v;
  if (!FindValuePos(s, key, v)) return false;
  if (v >= s.size() || s[v] != '"') return false;
  std::string acc;
  size_t i = v + 1;
  while (i < s.size()) {
    char c = s[i];
    if (c == '"') break;
    if (c == '\\' && i + 1 < s.size()) {
      char e = s[i + 1];
      if (e == 'n') acc += '\n';
      else if (e == 'r') acc += '\r';
      else if (e == 't') acc += '\t';
      else acc += e;
      i += 2;
      continue;
    }
    acc += c;
    ++i;
  }
  out = acc;
  return true;
}

// ---------- 地址栏候选名（Chromium 与 Firefox 的本地化无障碍名） ----------
//
// UI Automation 暴露的 Name 随浏览器/系统语言变化，这里同时给中英文；
// 名称匹配失败时退回“窗口顶部 + URL 形状”打分兜底（见下方打分逻辑）。

const wchar_t* kOmniboxNames[] = {
    // Chromium 系（Edge / Chrome / Brave / Vivaldi / Opera / Chromium）
    L"Address and search bar",
    L"Address bar",
    L"Search or enter address",
    L"地址和搜索栏",
    L"地址栏",
    // Firefox
    L"Search with Google or enter address",
    L"Search with Bing or enter address",
    L"Search with DuckDuckGo or enter address",
    L"Search or enter web address",
    L"搜索或输入网址",
    L"搜索或输入 Web 地址",
    // 少量其它语言兜底（主要仍靠打分路径）
    L"Adress- und Suchleiste",
    L"Barre d'adresse et de recherche",
    L"Barra de direcciones y de búsqueda",
    L"アドレス バー",
    L"주소 표시줄",
};

bool LooksLikeOmniboxName(const std::wstring& raw) {
  const std::wstring name = ToLowerWide(raw);
  if (name.empty()) return false;
  if (Contains(name, L"address") && Contains(name, L"search")) return true;
  if (Contains(name, L"address bar")) return true;
  if (Contains(name, L"地址") && Contains(name, L"搜索")) return true;
  if (Contains(name, L"地址栏")) return true;
  if (Contains(name, L"搜索或输入")) return true;
  if (Contains(name, L"enter address")) return true;
  return false;
}

bool LooksLikeOmniboxAutomId(const std::string& automId) {
  const std::string id = ToLowerAscii(automId);
  if (id.empty()) return false;
  if (id == "omnibox" || id == "urlbar" || id == "addressbar" || id == "address_edit") return true;
  if (id.rfind("view_", 0) == 0) return true;   // Chromium
  if (id.rfind("urlbar", 0) == 0) return true;  // Firefox
  return false;
}

// ---------- URL 形状判定（与 JS 侧 looksLikeUrl 同一套规则） ----------

bool IsAsciiAlnum(char c) {
  return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

bool LooksLikeUrl(const std::string& raw) {
  size_t b = 0, e = raw.size();
  while (b < e && (raw[b] == ' ' || raw[b] == '\t' || raw[b] == '\r' || raw[b] == '\n')) ++b;
  while (e > b && (raw[e - 1] == ' ' || raw[e - 1] == '\t' || raw[e - 1] == '\r' || raw[e - 1] == '\n')) --e;
  const std::string s = raw.substr(b, e - b);
  if (s.empty()) return false;
  for (char c : s) {
    if (c == ' ' || c == '\t' || c == '\n' || c == '\r') return false;  // 用户在输入搜索词
  }
  size_t i = 0;
  if (isalpha(static_cast<unsigned char>(s[0]))) {
    while (i < s.size() && (IsAsciiAlnum(s[i]) || s[i] == '+' || s[i] == '.' || s[i] == '-')) ++i;
    if (i + 2 < s.size() && s[i] == ':' && s[i + 1] == '/' && s[i + 2] == '/') return true;
  }
  const std::string lower = ToLowerAscii(s);
  const char* internalSchemes[] = {"about:", "chrome:", "edge:", "brave:", "vivaldi:", "opera:",
                                   "arc:",   "view-source:", "file:"};
  for (const char* sc : internalSchemes) {
    const size_t n = strlen(sc);
    if (lower.size() > n && lower.compare(0, n, sc) == 0) return true;
  }
  std::string hostport = s.substr(0, s.find_first_of("/?#"));
  if (hostport.empty()) return false;
  const size_t colon = hostport.find(':');
  const std::string host = colon == std::string::npos ? hostport : hostport.substr(0, colon);
  if (colon != std::string::npos) {
    const std::string port = hostport.substr(colon + 1);
    if (port.empty()) return false;
    for (char c : port) {
      if (c < '0' || c > '9') return false;
    }
  }
  if (host == "localhost") return true;
  if (host.find('.') == std::string::npos) return false;
  for (char c : host) {
    if (!(IsAsciiAlnum(c) || c == '-' || c == '.' || c == '_' || c == '%')) return false;
  }
  if (host.front() == '.' || host.back() == '.' || host.find("..") != std::string::npos) return false;
  return true;
}

// ---------- UIA 探测 ----------

struct ProbeOutcome {
  bool ok = false;
  std::string reason = "unknown";
  std::string value;    // UTF-8 地址栏原文
  std::string via = "none";
  std::string name;     // 控件无障碍名（诊断）
  std::string automId;  // 控件 AutomationId（诊断）
  int tries = 0;        // 本次探测内的重试次数（Chromium 建树较慢时需要）
};

void SafeRelease(IUnknown* p) {
  if (p) p->Release();
}

// ---------- UIA 客户端“在场声明” ----------
//
// 关键：Chromium 系浏览器（Edge/Chrome/Brave）默认不构建完整辅助功能树，
// 只有当它认为“存在辅助技术/UIA 客户端在监听”时才启用。
// 我们注册一个空实现的焦点事件处理器，让 UIA 核心把本进程登记为监听者，
// 浏览器随后才暴露真实控件树（否则只能看到 MSAA 桥的两个空壳子窗口）。

class NoopFocusHandler : public IUIAutomationFocusChangedEventHandler {
 public:
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    if (riid == __uuidof(IUnknown) || riid == __uuidof(IUIAutomationFocusChangedEventHandler)) {
      *ppv = static_cast<IUIAutomationFocusChangedEventHandler*>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return static_cast<ULONG>(InterlockedIncrement(&ref_)); }
  ULONG STDMETHODCALLTYPE Release() override {
    LONG r = InterlockedDecrement(&ref_);
    if (r == 0) delete this;
    return static_cast<ULONG>(r);
  }
  HRESULT STDMETHODCALLTYPE HandleFocusChangedEvent(IUIAutomationElement*) override { return S_OK; }

 private:
  LONG ref_ = 1;
};

class UiaListener {
 public:
  explicit UiaListener(IUIAutomation* uia) : uia_(uia) {
    handler_ = new NoopFocusHandler();
    hr_ = uia_->AddFocusChangedEventHandler(nullptr, handler_);
  }
  ~UiaListener() {
    if (SUCCEEDED(hr_)) uia_->RemoveFocusChangedEventHandler(handler_);
    if (handler_) handler_->Release();
  }
  bool ok() const { return SUCCEEDED(hr_); }
  HRESULT hr() const { return hr_; }

 private:
  IUIAutomation* uia_ = nullptr;
  NoopFocusHandler* handler_ = nullptr;
  HRESULT hr_ = E_FAIL;
};

std::wstring BstrToWstring(BSTR b) {
  if (!b) return std::wstring();
  return std::wstring(b, SysStringLen(b));
}

// 读取单个元素的地址栏文本（ValuePattern），同时带回名称与 AutomationId
bool ReadValue(IUIAutomationElement* el, std::wstring& value, std::wstring& name, std::string& automId) {
  if (!el) return false;
  BSTR n = nullptr;
  if (SUCCEEDED(el->get_CurrentName(&n)) && n) {
    name = BstrToWstring(n);
    SysFreeString(n);
  }
  BSTR aid = nullptr;
  if (SUCCEEDED(el->get_CurrentAutomationId(&aid)) && aid) {
    automId = WideToUtf8(BstrToWstring(aid));
    SysFreeString(aid);
  }
  IUIAutomationValuePattern* vp = nullptr;
  HRESULT hr = el->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&vp));
  if (FAILED(hr) || !vp) return false;
  BSTR v = nullptr;
  hr = vp->get_CurrentValue(&v);
  vp->Release();
  if (FAILED(hr) || !v) return false;
  value = BstrToWstring(v);
  SysFreeString(v);
  return true;
}

// 名称优先路径：一次 FindFirst（And(Edit, Or(候选名))）
bool ProbeByName(IUIAutomation* uia, IUIAutomationElement* root, ProbeOutcome& out) {
  VARIANT vt;
  VariantInit(&vt);
  vt.vt = VT_I4;
  vt.lVal = UIA_EditControlTypeId;
  IUIAutomationCondition* editCond = nullptr;
  if (FAILED(uia->CreatePropertyCondition(UIA_ControlTypePropertyId, vt, &editCond)) || !editCond) return false;

  std::vector<IUIAutomationCondition*> nameConds;
  for (const wchar_t* n : kOmniboxNames) {
    VARIANT nv;
    VariantInit(&nv);
    nv.vt = VT_BSTR;
    nv.bstrVal = SysAllocString(n);
    IUIAutomationCondition* c = nullptr;
    if (SUCCEEDED(uia->CreatePropertyCondition(UIA_NamePropertyId, nv, &c)) && c) nameConds.push_back(c);
    VariantClear(&nv);
  }
  IUIAutomationCondition* nameOr = nullptr;
  if (!nameConds.empty()) {
    SAFEARRAY* sa = SafeArrayCreateVector(VT_UNKNOWN, 0, static_cast<ULONG>(nameConds.size()));
    if (sa) {
      for (LONG i = 0; i < static_cast<LONG>(nameConds.size()); ++i) {
        SafeArrayPutElement(sa, &i, nameConds[static_cast<size_t>(i)]);
      }
      uia->CreateOrConditionFromArray(sa, &nameOr);
      SafeArrayDestroy(sa);
    }
  }
  IUIAutomationCondition* both = nullptr;
  if (nameOr) uia->CreateAndCondition(editCond, nameOr, &both);

  bool found = false;
  IUIAutomationElement* el = nullptr;
  if (both && SUCCEEDED(root->FindFirst(TreeScope_Descendants, both, &el)) && el) {
    std::wstring value, name;
    std::string automId;
    if (ReadValue(el, value, name, automId)) {
      const std::string utf8 = WideToUtf8(value);
      if (!utf8.empty()) {
        out.ok = true;
        out.value = utf8;
        out.via = "name";
        out.name = WideToUtf8(name);
        out.automId = automId;
        found = true;
      }
    }
    el->Release();
  }

  SafeRelease(both);
  SafeRelease(nameOr);
  for (auto* c : nameConds) c->Release();
  editCond->Release();
  return found;
}

struct Candidate {
  IUIAutomationElement* el = nullptr;
  std::wstring name;
  std::string automId;
  RECT rect = {0, 0, 0, 0};
  int score = 0;
};

// 打分兜底路径：枚举全部 Edit，读前 3 个候选的值
void ProbeByScan(IUIAutomation* uia, IUIAutomationElement* root, HWND hwnd, ProbeOutcome& out) {
  RECT winRect = {0, 0, 0, 0};
  GetWindowRect(hwnd, &winRect);

  VARIANT vt;
  VariantInit(&vt);
  vt.vt = VT_I4;
  vt.lVal = UIA_EditControlTypeId;
  IUIAutomationCondition* editCond = nullptr;
  if (FAILED(uia->CreatePropertyCondition(UIA_ControlTypePropertyId, vt, &editCond)) || !editCond) {
    out.reason = "condition-failed";
    return;
  }
  IUIAutomationCacheRequest* cr = nullptr;
  if (SUCCEEDED(uia->CreateCacheRequest(&cr)) && cr) {
    cr->put_TreeScope(TreeScope_Descendants);
    cr->put_AutomationElementMode(AutomationElementMode_Full);
    cr->AddProperty(UIA_NamePropertyId);
    cr->AddProperty(UIA_AutomationIdPropertyId);
    cr->AddProperty(UIA_BoundingRectanglePropertyId);
    cr->AddProperty(UIA_IsOffscreenPropertyId);
  }
  IUIAutomationElementArray* arr = nullptr;
  HRESULT hr = cr ? root->FindAllBuildCache(TreeScope_Descendants, editCond, cr, &arr)
                  : root->FindAll(TreeScope_Descendants, editCond, &arr);
  SafeRelease(cr);
  editCond->Release();

  std::vector<Candidate> cands;
  if (SUCCEEDED(hr) && arr) {
    int len = 0;
    arr->get_Length(&len);
    for (int i = 0; i < len; ++i) {
      IUIAutomationElement* el = nullptr;
      if (FAILED(arr->GetElement(i, &el)) || !el) continue;

      Candidate c;
      c.el = el;
      BSTR b = nullptr;
      if (SUCCEEDED(el->get_CachedName(&b)) && b) {
        c.name = BstrToWstring(b);
        SysFreeString(b);
      }
      if (SUCCEEDED(el->get_CachedAutomationId(&b)) && b) {
        c.automId = WideToUtf8(BstrToWstring(b));
        SysFreeString(b);
      }
      RECT rc = {0, 0, 0, 0};
      if (FAILED(el->get_CachedBoundingRectangle(&rc))) rc = {0, 0, 0, 0};
      c.rect = rc;
      BOOL off = TRUE;
      if (FAILED(el->get_CachedIsOffscreen(&off))) off = TRUE;

      if (off != FALSE) {  // 不可见控件直接跳过（全屏时地址栏常处于此状态）
        el->Release();
        continue;
      }
      int score = 0;
      if (LooksLikeOmniboxName(c.name)) score += 4;
      if (LooksLikeOmniboxAutomId(c.automId)) score += 3;
      const LONG relTop = c.rect.top - winRect.top;
      const LONG h = c.rect.bottom - c.rect.top;
      const LONG w = c.rect.right - c.rect.left;
      if (relTop >= 0 && relTop < 160 && h > 0 && h < 80 && w > 120) score += 2;
      c.score = score;
      cands.push_back(c);
    }
    arr->Release();
  }

  std::stable_sort(cands.begin(), cands.end(),
                   [](const Candidate& a, const Candidate& b) { return a.score > b.score; });

  std::string fallbackValue, fallbackName, fallbackAutom;
  int tried = 0;
  for (Candidate& c : cands) {
    if (tried >= 3) break;
    if (c.score <= 0) break;  // 低分候选不值得再花跨进程调用
    ++tried;
    std::wstring value, name;
    std::string automId = c.automId;
    if (ReadValue(c.el, value, name, automId)) {
      const std::string utf8 = WideToUtf8(value);
      if (!utf8.empty()) {
        if (LooksLikeUrl(utf8)) {
          out.ok = true;
          out.value = utf8;
          out.via = LooksLikeOmniboxName(c.name) ? "name" : (LooksLikeOmniboxAutomId(c.automId) ? "automid" : "top");
          out.name = WideToUtf8(c.name.empty() ? name : c.name);
          out.automId = automId;
          break;
        }
        if (fallbackValue.empty()) {
          fallbackValue = utf8;
          fallbackName = WideToUtf8(c.name.empty() ? name : c.name);
          fallbackAutom = automId;
        }
      }
    }
  }
  for (Candidate& c : cands) {
    if (c.el) {
      c.el->Release();
      c.el = nullptr;
    }
  }

  if (!out.ok && !fallbackValue.empty()) {
    // 有值但不像 URL：可能用户正在地址栏输入；交给 JS 侧按 looksLikeUrl 丢弃
    out.ok = true;
    out.value = fallbackValue;
    out.via = "top";
    out.name = fallbackName;
    out.automId = fallbackAutom;
  }
}

ProbeOutcome DoProbe(IUIAutomation* uia, HWND hwnd) {
  ProbeOutcome out;
  if (!uia) {
    out.reason = "no-uia";
    return out;
  }
  if (!hwnd || !IsWindow(hwnd)) {
    out.reason = "window-gone";
    return out;
  }

  // Chromium 系（Edge/Chrome/Brave）的辅助功能树是“按需异步激活”的：
  // 第一个 UIA 客户端出现时浏览器才开始建树，最初几十~几百毫秒可能只返回空壳（0 个控件）。
  // 因此在本进程内做有限次短重试，仍然失败才上报 no-edit，绝不猜测 URL。
  //
  // 实测：浏览器偶尔会长时间不再暴露控件树（见验收报告“已知限制”），
  // 这里不做更长的等待，超预算立即返回，由 JS 层降级为 url=null 并继续补查。
  const long long t0 = NowMs();
  const int kMaxTries = 8;
  const long long kRetryBudgetMs = 1000;
  for (int attempt = 1; attempt <= kMaxTries; ++attempt) {
    out = ProbeOutcome();  // 每次重试前清空，避免残留半成品
    out.tries = attempt;

    IUIAutomationElement* root = nullptr;
    HRESULT hr = uia->ElementFromHandle(hwnd, &root);
    if (FAILED(hr) || !root) {
      char b[64];
      snprintf(b, sizeof(b), "element-from-handle:0x%08lx", static_cast<unsigned long>(hr));
      out.reason = b;
      return out;  // 窗口已关闭/权限不足，重试无意义
    }
    if (!ProbeByName(uia, root, out)) {
      ProbeByScan(uia, root, hwnd, out);
    }
    root->Release();

    if (out.ok) return out;
    if (out.reason == "unknown") out.reason = "no-edit";
    if (out.reason != "no-edit") return out;              // 非“没找到”，不重试
    if (NowMs() - t0 > kRetryBudgetMs) return out;        // 超出预算，交给上层降级为 title
    Sleep(140);
  }
  return out;
}

// ---------- 请求与线程 ----------

struct Request {
  long long id = 0;
  unsigned long long hwnd = 0;
  int timeoutMs = 1500;
};

std::mutex g_qMu;
std::condition_variable g_qCv;
std::deque<Request> g_queue;
bool g_stop = false;

std::atomic<bool> g_busy{false};
std::atomic<long long> g_inflightId{-1};
std::atomic<unsigned long long> g_inflightHwnd{0};
std::atomic<long long> g_inflightStart{0};
std::atomic<int> g_inflightTimeout{1500};
std::atomic<bool> g_inflightReported{false};

void EmitProbeOk(const Request& r, const ProbeOutcome& o, long long ms) {
  char head[16384];
  snprintf(head, sizeof(head),
           "{\"type\":\"probe\",\"id\":%lld,\"hwnd\":%llu,\"ok\":true,\"value\":\"%s\",\"via\":\"%s\","
           "\"name\":\"%s\",\"automId\":\"%s\",\"tries\":%d,\"ms\":%lld,\"ts\":%lld}",
           r.id, r.hwnd, JsonEscape(o.value).c_str(), JsonEscape(o.via).c_str(),
           JsonEscape(o.name).c_str(), JsonEscape(o.automId).c_str(), o.tries, ms, NowMs());
  OutRaw(head);
}

void EmitProbeFail(long long id, unsigned long long hwnd, const std::string& reason, long long ms, int tries = 0) {
  char buf[512];
  snprintf(buf, sizeof(buf),
           "{\"type\":\"probe\",\"id\":%lld,\"hwnd\":%llu,\"ok\":false,\"reason\":\"%s\",\"tries\":%d,\"ms\":%lld,\"ts\":%lld}",
           id, hwnd, JsonEscape(reason).c_str(), tries, ms, NowMs());
  OutRaw(buf);
}

void EmitBye(const char* reason) {
  char buf[160];
  snprintf(buf, sizeof(buf), "{\"type\":\"bye\",\"reason\":\"%s\",\"ts\":%lld}", reason, NowMs());
  OutRaw(buf);
}

// ---------- 进程完整性级别 ----------
//
// 实测结论：低完整性（Low）进程会被 UIPI 拦住，无法向中完整性的浏览器进程索取 UIA 控件树，
// 表现为只看到 "Intermediate D3D Window" 一个空壳（descendants=2、edits=0）。
// 典型诱因：exe 放在带 Low 完整性标签的目录里（如被沙箱标记的项目目录）。
DWORD CurrentIntegrityRid() {
  HANDLE tok = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &tok)) return 0;
  BYTE buf[256] = {0};
  DWORD len = 0;
  DWORD rid = 0;
  if (GetTokenInformation(tok, TokenIntegrityLevel, buf, sizeof(buf), &len) && len) {
    auto* tml = reinterpret_cast<TOKEN_MANDATORY_LABEL*>(buf);
    if (tml->Label.Sid) {
      const UCHAR count = *GetSidSubAuthorityCount(tml->Label.Sid);
      if (count > 0) {
        const DWORD* sub = GetSidSubAuthority(tml->Label.Sid, static_cast<DWORD>(count) - 1);
        if (sub) rid = *sub;
      }
    }
  }
  CloseHandle(tok);
  return rid;
}

const char* IntegrityName(DWORD rid) {
  if (rid == 0) return "unknown";
  if (rid < 0x2000) return "low";
  if (rid < 0x3000) return "medium";
  return "high";
}

void UiaThreadProc() {
  HRESULT hrCo = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  IUIAutomation* uia = nullptr;
  HRESULT hr = CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&uia));
  // 进程启动即声明“UIA 客户端在场”，让 Chromium 系浏览器提前建好辅助功能树
  UiaListener* listener = nullptr;
  if (SUCCEEDED(hr) && uia) listener = new UiaListener(uia);
  char head[260];
  snprintf(head, sizeof(head),
           "{\"type\":\"hello\",\"proto\":1,\"pid\":%lu,\"arch\":\"%s\",\"uia\":%ld,\"listen\":%d,\"il\":\"%s\",\"ts\":%lld}",
           static_cast<unsigned long>(GetCurrentProcessId()), sizeof(void*) == 8 ? "x64" : "x86",
           static_cast<long>(hr), (listener && listener->ok()) ? 1 : 0, IntegrityName(CurrentIntegrityRid()),
           NowMs());
  OutRaw(head);
  if (FAILED(hr)) ErrLog("CoCreateInstance(CUIAutomation) failed hr=0x%08lx", static_cast<unsigned long>(hr));

  for (;;) {
    Request r;
    {
      std::unique_lock<std::mutex> lk(g_qMu);
      g_qCv.wait(lk, [] { return g_stop || !g_queue.empty(); });
      if (g_queue.empty()) break;  // 仅在 g_stop 时为空
      r = g_queue.front();
      g_queue.pop_front();
    }
    const long long t0 = NowMs();
    g_inflightId.store(r.id);
    g_inflightHwnd.store(r.hwnd);
    g_inflightTimeout.store(r.timeoutMs);
    g_inflightReported.store(false);
    g_inflightStart.store(t0);
    g_busy.store(true);

    ProbeOutcome o = DoProbe(uia, reinterpret_cast<HWND>(static_cast<uintptr_t>(r.hwnd)));

    g_busy.store(false);
    const long long ms = NowMs() - t0;
    if (g_inflightReported.load()) {
      LogV("probe %lld finished after timeout report (%lldms), result dropped", r.id, ms);
    } else if (o.ok) {
      EmitProbeOk(r, o, ms);
    } else {
      EmitProbeFail(r.id, r.hwnd, o.reason, ms, o.tries);
    }
  }
  delete listener;   // 必须先注销监听器再释放 IUIAutomation
  SafeRelease(uia);
  if (SUCCEEDED(hrCo)) CoUninitialize();
}

void WatchdogThreadProc() {
  long long stuckSince = 0;
  for (;;) {
    Sleep(150);
    if (g_stop) return;
    if (!g_busy.load()) {
      stuckSince = 0;
      continue;
    }
    const long long start = g_inflightStart.load();
    if (start <= 0) continue;
    const long long elapsed = NowMs() - start;
    if (!g_inflightReported.load()) {
      if (elapsed > static_cast<long long>(g_inflightTimeout.load()) + 300) {
        // 先给 JS 回执，避免上层一直等；UIA 调用本身无法取消
        g_inflightReported.store(true);
        EmitProbeFail(g_inflightId.load(), g_inflightHwnd.load(), "timeout", elapsed);
        ErrLog("probe %lld timeout after %lldms", g_inflightId.load(), elapsed);
        stuckSince = NowMs();
      }
    } else if (stuckSince > 0 && NowMs() - stuckSince > 8000) {
      // 卡死超过 8 秒：自我了断，交给 JS 侧重启（避免半死进程长期占用）
      ErrLog("UIA call stuck >8s, exiting for restart");
      EmitBye("hung");
      fflush(nullptr);
      ExitProcess(7);
    }
  }
}

void HandleCommand(const std::string& line) {
  std::string cmd;
  if (!JsonGetString(line, "cmd", cmd)) {
    LogV("ignore malformed line (%zu bytes)", line.size());
    return;
  }
  if (cmd == "probe") {
    Request r;
    if (!JsonGetNumber(line, "id", r.id)) return;
    long long hwnd = 0;
    if (JsonGetNumber(line, "hwnd", hwnd)) r.hwnd = static_cast<unsigned long long>(hwnd);
    long long timeout = 0;
    if (JsonGetNumber(line, "timeoutMs", timeout) && timeout >= 300 && timeout <= 10000) {
      r.timeoutMs = static_cast<int>(timeout);
    }
    if (r.hwnd == 0) {
      HWND fg = GetForegroundWindow();
      r.hwnd = static_cast<unsigned long long>(reinterpret_cast<uintptr_t>(fg));
    }
    {
      std::lock_guard<std::mutex> lk(g_qMu);
      if (g_queue.size() >= 8) g_queue.pop_front();  // 背压：最多积压 8 条
      g_queue.push_back(r);
    }
    g_qCv.notify_one();
    return;
  }
  if (cmd == "ping") {
    long long n = 0;
    JsonGetNumber(line, "n", n);
    char buf[128];
    snprintf(buf, sizeof(buf), "{\"type\":\"pong\",\"n\":%lld,\"ts\":%lld}", n, NowMs());
    OutRaw(buf);
    return;
  }
  if (cmd == "shutdown") {
    ErrLog("shutdown command received");
    {
      std::lock_guard<std::mutex> lk(g_qMu);
      g_stop = true;
      g_queue.clear();
    }
    g_qCv.notify_all();
    return;
  }
  LogV("unknown cmd: %s", cmd.c_str());
}

void StdinThreadProc() {
  HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
  if (hIn == INVALID_HANDLE_VALUE || hIn == nullptr) {
    ErrLog("stdin unavailable");
    EmitBye("stdin-eof");
    ExitProcess(0);
  }
  std::string buf;
  char chunk[4096];
  for (;;) {
    DWORD read = 0;
    if (!ReadFile(hIn, chunk, sizeof(chunk), &read, nullptr) || read == 0) {
      ErrLog("stdin closed");
      {
        std::lock_guard<std::mutex> lk(g_qMu);
        g_stop = true;
        g_queue.clear();
      }
      g_qCv.notify_all();
      return;
    }
    buf.append(chunk, read);
    size_t pos;
    while ((pos = buf.find('\n')) != std::string::npos) {
      std::string line = buf.substr(0, pos);
      buf.erase(0, pos + 1);
      if (!line.empty() && line.back() == '\r') line.pop_back();
      if (!line.empty()) HandleCommand(line);
    }
    if (buf.size() > 64 * 1024) {
      ErrLog("stdin line too long, dropped %zu bytes", buf.size());
      buf.clear();
    }
  }
}

// ---------- 命令行工具（自检 / 基准 / 结构导出），供独立测试使用 ----------

HWND ForegroundWindowHandle() { return GetForegroundWindow(); }

std::wstring WindowTitle(HWND h) {
  wchar_t buf[512] = {0};
  int n = GetWindowTextW(h, buf, 511);
  return std::wstring(buf, n > 0 ? n : 0);
}

int RunSelftest(HWND target) {
  HWND fg = target ? target : ForegroundWindowHandle();
  DWORD pid = 0;
  if (fg) GetWindowThreadProcessId(fg, &pid);
  const std::wstring title = fg ? WindowTitle(fg) : L"";
  printf("browser-probe selftest\n");
  const DWORD il = CurrentIntegrityRid();
  printf("integrity=%s(0x%lx)\n", IntegrityName(il), static_cast<unsigned long>(il));
  if (il != 0 && il < 0x2000) {
    printf("warn=low-integrity: UIPI 会阻止读取浏览器控件树，请把本程序放到普通目录（如 %%LOCALAPPDATA%%）运行\n");
  }
  printf("foreground hwnd=%p pid=%lu title=%s\n", reinterpret_cast<void*>(fg), pid, WideToUtf8(title).c_str());

  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  IUIAutomation* uia = nullptr;
  HRESULT hr = CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&uia));
  printf("uia init hr=0x%08lx\n", static_cast<unsigned long>(hr));
  if (SUCCEEDED(hr) && uia) {
    const long long t0 = NowMs();
    ProbeOutcome o = DoProbe(uia, fg);
    const long long ms = NowMs() - t0;
    if (o.ok) {
      printf("probe ok via=%s tries=%d ms=%lld\n  value=%s\n  control=%s automId=%s\n",
             o.via.c_str(), o.tries, ms, o.value.c_str(), o.name.c_str(), o.automId.c_str());
    } else {
      printf("probe failed reason=%s tries=%d ms=%lld\n", o.reason.c_str(), o.tries, ms);
    }
    uia->Release();
  }
  CoUninitialize();
  return 0;
}

int RunDump(HWND fg) {
  if (!fg) {
    printf("no foreground window\n");
    return 1;
  }
  printf("dump edits of hwnd=%p title=%s\n", reinterpret_cast<void*>(fg), WideToUtf8(WindowTitle(fg)).c_str());
  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  IUIAutomation* uia = nullptr;
  HRESULT hr = CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&uia));
  if (FAILED(hr) || !uia) {
    printf("uia unavailable\n");
    CoUninitialize();
    return 2;
  }
  IUIAutomationElement* root = nullptr;
  if (FAILED(uia->ElementFromHandle(fg, &root)) || !root) {
    printf("ElementFromHandle failed\n");
    uia->Release();
    CoUninitialize();
    return 3;
  }

  // 根元素概况：判断拿到的是 Chromium 真实树，还是空壳 MSAA 桥
  {
    BSTR cls = nullptr, nm = nullptr;
    root->get_CurrentClassName(&cls);
    root->get_CurrentName(&nm);
    CONTROLTYPEID ct = 0;
    root->get_CurrentControlType(&ct);
    printf("root controlType=%ld class=\"%s\" name=\"%s\"\n", static_cast<long>(ct),
           WideToUtf8(BstrToWstring(cls)).c_str(), WideToUtf8(BstrToWstring(nm)).c_str());
    if (cls) SysFreeString(cls);
    if (nm) SysFreeString(nm);
    IUIAutomationTreeWalker* walker = nullptr;
    if (SUCCEEDED(uia->get_ControlViewWalker(&walker)) && walker) {
      IUIAutomationElement* child = nullptr;
      int shown = 0;
      if (SUCCEEDED(walker->GetFirstChildElement(root, &child)) && child) {
        for (;;) {
          BSTR c2 = nullptr, n2 = nullptr;
          child->get_CurrentClassName(&c2);
          child->get_CurrentName(&n2);
          CONTROLTYPEID ct2 = 0;
          child->get_CurrentControlType(&ct2);
          std::string nm2 = WideToUtf8(BstrToWstring(n2));
          if (nm2.size() > 60) nm2 = nm2.substr(0, 60);
          printf("  child[%d] ct=%ld class=\"%s\" name=\"%s\"\n", shown, static_cast<long>(ct2),
                 WideToUtf8(BstrToWstring(c2)).c_str(), nm2.c_str());
          if (c2) SysFreeString(c2);
          if (n2) SysFreeString(n2);
          ++shown;
          if (shown >= 40) {
            child->Release();
            break;
          }
          // 注意：必须先取下一个兄弟，再释放当前元素，否则 GetNextSiblingElement 会拿到已释放指针
          IUIAutomationElement* next = nullptr;
          HRESULT hrNext = walker->GetNextSiblingElement(child, &next);
          child->Release();
          if (FAILED(hrNext) || !next) break;
          child = next;
        }
      }
      printf("  visible children=%d\n", shown);
      walker->Release();
    }
  }

  VARIANT vt;
  VariantInit(&vt);
  vt.vt = VT_I4;
  vt.lVal = UIA_EditControlTypeId;
  IUIAutomationCondition* cond = nullptr;
  uia->CreatePropertyCondition(UIA_ControlTypePropertyId, vt, &cond);
  IUIAutomationElementArray* arr = nullptr;
  if (cond && SUCCEEDED(root->FindAll(TreeScope_Descendants, cond, &arr)) && arr) {
    int len = 0;
    arr->get_Length(&len);
    RECT wr = {0, 0, 0, 0};
    GetWindowRect(fg, &wr);
    printf("window rect=(%ld,%ld)-(%ld,%ld) edits=%d\n", wr.left, wr.top, wr.right, wr.bottom, len);
    for (int i = 0; i < len; ++i) {
      IUIAutomationElement* el = nullptr;
      if (FAILED(arr->GetElement(i, &el)) || !el) continue;
      std::wstring name, value;
      std::string automId;
      const bool got = ReadValue(el, value, name, automId);
      RECT rc = {0, 0, 0, 0};
      el->get_CurrentBoundingRectangle(&rc);
      BOOL off = FALSE;
      el->get_CurrentIsOffscreen(&off);
      const std::string utf8 = WideToUtf8(value);
      printf("[%d] name=\"%s\" automId=\"%s\" rect=(%ld,%ld,%ld,%ld) relTop=%ld offscreen=%d read=%d len=%zu urlLike=%d omniboxName=%d automIdLike=%d\n",
             i, WideToUtf8(name).c_str(), automId.c_str(), rc.left, rc.top, rc.right, rc.bottom,
             rc.top - wr.top, off != FALSE ? 1 : 0, got ? 1 : 0, utf8.size(),
             LooksLikeUrl(utf8) ? 1 : 0, LooksLikeOmniboxName(name) ? 1 : 0,
             LooksLikeOmniboxAutomId(automId) ? 1 : 0);
      el->Release();
    }
    arr->Release();
  }
  if (cond) cond->Release();
  root->Release();
  uia->Release();
  CoUninitialize();
  return 0;
}

// 结构变化事件处理器（空实现）：注册到“具体元素 + Subtree”才算真正的 UIA 客户端监听，
// 这是让 Chromium 打开辅助功能树的标准做法之一（比焦点事件更强）。
class NoopAutomationHandler : public IUIAutomationEventHandler {
 public:
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    if (riid == __uuidof(IUnknown) || riid == __uuidof(IUIAutomationEventHandler)) {
      *ppv = static_cast<IUIAutomationEventHandler*>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return static_cast<ULONG>(InterlockedIncrement(&ref_)); }
  ULONG STDMETHODCALLTYPE Release() override {
    LONG r = InterlockedDecrement(&ref_);
    if (r == 0) delete this;
    return static_cast<ULONG>(r);
  }
  HRESULT STDMETHODCALLTYPE HandleAutomationEvent(IUIAutomationElement*, EVENTID) override { return S_OK; }

 private:
  LONG ref_ = 1;
};

int RunListenTest(HWND hwnd) {
  if (!hwnd) hwnd = ForegroundWindowHandle();
  printf("listen-test hwnd=%p clientsBefore=%d\n", reinterpret_cast<void*>(hwnd), UiaClientsAreListening() ? 1 : 0);
  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  IUIAutomation* uia = nullptr;
  if (FAILED(CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&uia))) || !uia) {
    printf("uia unavailable\n");
    CoUninitialize();
    return 2;
  }
  IUIAutomationElement* root = nullptr;
  if (FAILED(uia->ElementFromHandle(hwnd, &root)) || !root) {
    printf("ElementFromHandle failed\n");
    uia->Release();
    CoUninitialize();
    return 3;
  }
  int all = -1, edits = -1;
  {
    IUIAutomationCondition* tc = nullptr;
    uia->CreateTrueCondition(&tc);
    IUIAutomationElementArray* a = nullptr;
    if (tc && SUCCEEDED(root->FindAll(TreeScope_Descendants, tc, &a)) && a) {
      a->get_Length(&all);
      a->Release();
    }
    if (tc) tc->Release();
  }
  printf("before-register descendants=%d\n", all);

  NoopAutomationHandler* h = new NoopAutomationHandler();
  HRESULT hr = uia->AddAutomationEventHandler(UIA_StructureChangedEventId, root, TreeScope_Subtree, nullptr, h);
  printf("AddAutomationEventHandler(struct) hr=0x%08lx clientsNow=%d\n", static_cast<unsigned long>(hr),
         UiaClientsAreListening() ? 1 : 0);
  for (int i = 0; i < 10; ++i) {
    Sleep(500);
    int n = -1;
    IUIAutomationCondition* tc = nullptr;
    uia->CreateTrueCondition(&tc);
    IUIAutomationElementArray* a = nullptr;
    if (tc && SUCCEEDED(root->FindAll(TreeScope_Descendants, tc, &a)) && a) {
      a->get_Length(&n);
      a->Release();
    }
    if (tc) tc->Release();
    printf("wait[%d] descendants=%d clients=%d\n", i, n, UiaClientsAreListening() ? 1 : 0);
    (void)edits;
    if (n > 2) break;
  }
  if (SUCCEEDED(hr)) uia->RemoveAutomationEventHandler(UIA_StructureChangedEventId, root, h);
  h->Release();
  root->Release();
  uia->Release();
  CoUninitialize();
  return 0;
}

// 逐级导航（GetFirstChildElement/GetNextSiblingElement）vs 批量 FindAll 的可见性对照。
// 背景：实测同一 hwnd 下，FindAll(Descendants, TrueCondition) 只返回 2 个元素（D3D 壳 + 标题栏），
// 而 .NET 客户端能看到 600+ 个。怀疑 Chromium 的提供商只支持“按需逐级展开”，不支持批量查询。
struct WalkStat {
  int nodes = 0;
  int edits = 0;
  int maxDepth = 0;
  int depthLimited = 0;
};

void WalkTree(IUIAutomationTreeWalker* w, IUIAutomationElement* el, int depth, int maxDepth, int nodeBudget,
              int printLimit, WalkStat& st) {
  if (!w || !el || depth > maxDepth || st.nodes >= nodeBudget) return;
  ++st.nodes;
  if (depth > st.maxDepth) st.maxDepth = depth;

  CONTROLTYPEID ct = 0;
  el->get_CurrentControlType(&ct);
  BSTR cls = nullptr, nm = nullptr, aid = nullptr;
  if (st.nodes <= printLimit) {
    el->get_CurrentClassName(&cls);
    el->get_CurrentName(&nm);
    el->get_CurrentAutomationId(&aid);
    std::string n = WideToUtf8(BstrToWstring(nm));
    if (n.size() > 50) n = n.substr(0, 50);
    printf("%*s[%d] ct=%ld class=\"%s\" name=\"%s\" id=\"%s\"\n", depth * 2, "", st.nodes,
           static_cast<long>(ct), WideToUtf8(BstrToWstring(cls)).c_str(), n.c_str(),
           WideToUtf8(BstrToWstring(aid)).c_str());
  }
  if (cls) SysFreeString(cls);
  if (nm) SysFreeString(nm);
  if (aid) SysFreeString(aid);

  if (ct == UIA_EditControlTypeId) {
    ++st.edits;
    std::wstring value, name;
    std::string automId;
    const bool got = ReadValue(el, value, name, automId);
    printf("%*sEDIT name=\"%s\" id=\"%s\" read=%d value=\"%s\"\n", depth * 2, "",
           WideToUtf8(name).c_str(), automId.c_str(), got ? 1 : 0, WideToUtf8(value).c_str());
  }

  IUIAutomationElement* child = nullptr;
  if (FAILED(w->GetFirstChildElement(el, &child)) || !child) return;
  for (;;) {
    WalkTree(w, child, depth + 1, maxDepth, nodeBudget, printLimit, st);
    IUIAutomationElement* next = nullptr;
    HRESULT hrNext = w->GetNextSiblingElement(child, &next);
    child->Release();
    if (FAILED(hrNext) || !next) break;
    child = next;
  }
}

int RunWalk(HWND hwnd) {
  if (!hwnd) hwnd = ForegroundWindowHandle();
  printf("walk hwnd=%p title=%s\n", reinterpret_cast<void*>(hwnd), WideToUtf8(WindowTitle(hwnd)).c_str());
  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  IUIAutomation* uia = nullptr;
  if (FAILED(CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&uia))) || !uia) {
    printf("uia unavailable\n");
    CoUninitialize();
    return 2;
  }
  IUIAutomationElement* root = nullptr;
  if (FAILED(uia->ElementFromHandle(hwnd, &root)) || !root) {
    printf("ElementFromHandle failed\n");
    uia->Release();
    CoUninitialize();
    return 3;
  }
  for (int pass = 0; pass < 2; ++pass) {
    IUIAutomationTreeWalker* w = nullptr;
    if (pass == 0) uia->get_RawViewWalker(&w);
    else uia->get_ControlViewWalker(&w);
    if (!w) continue;
    WalkStat st;
    printf("--- %s walker ---\n", pass == 0 ? "raw" : "control");
    WalkTree(w, root, 0, 30, 4000, 45, st);
    printf("--- %s walker: nodes=%d edits=%d maxDepth=%d ---\n", pass == 0 ? "raw" : "control", st.nodes,
           st.edits, st.maxDepth);
    w->Release();
  }
  root->Release();
  uia->Release();
  CoUninitialize();
  return 0;
}

// 统计一棵窗口子树的规模（用于诊断不同 UIA 客户端/系统设置下的可见性）
void CountTree(IUIAutomation* u, HWND hwnd, int& all, int& edits) {
  all = -1;
  edits = -1;
  if (!u) return;
  IUIAutomationElement* root = nullptr;
  if (FAILED(u->ElementFromHandle(hwnd, &root)) || !root) return;
  IUIAutomationCondition* tc = nullptr;
  u->CreateTrueCondition(&tc);
  VARIANT vt;
  VariantInit(&vt);
  vt.vt = VT_I4;
  vt.lVal = UIA_EditControlTypeId;
  IUIAutomationCondition* ec = nullptr;
  u->CreatePropertyCondition(UIA_ControlTypePropertyId, vt, &ec);
  IUIAutomationElementArray* a = nullptr;
  if (tc && SUCCEEDED(root->FindAll(TreeScope_Descendants, tc, &a)) && a) {
    a->get_Length(&all);
    a->Release();
  }
  a = nullptr;
  if (ec && SUCCEEDED(root->FindAll(TreeScope_Descendants, ec, &a)) && a) {
    a->get_Length(&edits);
    a->Release();
  }
  if (tc) tc->Release();
  if (ec) ec->Release();
  root->Release();
}

// 诊断：验证 COM 套间模型（STA/MTA）对树深度的影响
int RunDiag(HWND hwnd, bool sta) {
  if (!hwnd) hwnd = ForegroundWindowHandle();
  printf("diag hwnd=%p mode=%s title=%s\n", reinterpret_cast<void*>(hwnd), sta ? "STA" : "MTA",
         WideToUtf8(WindowTitle(hwnd)).c_str());
  HRESULT hrCo = CoInitializeEx(nullptr, sta ? COINIT_APARTMENTTHREADED : COINIT_MULTITHREADED);
  printf("CoInitializeEx hr=0x%08lx\n", static_cast<unsigned long>(hrCo));
  IUIAutomation* uia = nullptr;
  if (FAILED(CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&uia))) || !uia) {
    printf("uia unavailable\n");
    if (SUCCEEDED(hrCo)) CoUninitialize();
    return 2;
  }
  IUIAutomationCondition* trueCond = nullptr;
  uia->CreateTrueCondition(&trueCond);
  VARIANT vt;
  VariantInit(&vt);
  vt.vt = VT_I4;
  vt.lVal = UIA_EditControlTypeId;
  IUIAutomationCondition* editCond = nullptr;
  uia->CreatePropertyCondition(UIA_ControlTypePropertyId, vt, &editCond);

  auto pump = [](int ms) {
    const DWORD end = GetTickCount() + static_cast<DWORD>(ms);
    MSG msg;
    while (GetTickCount() < end) {
      while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
      }
      Sleep(15);
    }
  };

  auto counts = [&](const char* label) {
    IUIAutomationElement* root = nullptr;
    int all = -1, edits = -1;
    if (SUCCEEDED(uia->ElementFromHandle(hwnd, &root)) && root) {
      IUIAutomationElementArray* a = nullptr;
      if (trueCond && SUCCEEDED(root->FindAll(TreeScope_Descendants, trueCond, &a)) && a) {
        a->get_Length(&all);
        a->Release();
      }
      a = nullptr;
      if (editCond && SUCCEEDED(root->FindAll(TreeScope_Descendants, editCond, &a)) && a) {
        a->get_Length(&edits);
        a->Release();
      }
      root->Release();
    }
    printf("%s: descendants=%d edits=%d\n", label, all, edits);
    return edits;
  };

  counts("before-listener");
  pump(300);
  counts("after-300ms");

  // 触发点实验：像 MSAA 客户端那样发 WM_GETOBJECT(OBJID_CLIENT)，
  // 看能否让浏览器把辅助功能树整体打开（Chromium 的 AT 检测入口）
  {
    LRESULT lr = SendMessageW(hwnd, WM_GETOBJECT, 0, static_cast<LPARAM>(OBJID_CLIENT));
    printf("poke top WM_GETOBJECT(OBJID_CLIENT) -> 0x%llx\n", static_cast<unsigned long long>(lr));
    std::vector<HWND> kids;
    EnumChildWindows(hwnd, [](HWND h, LPARAM lp) -> BOOL {
      reinterpret_cast<std::vector<HWND>*>(lp)->push_back(h);
      return TRUE;
    }, reinterpret_cast<LPARAM>(&kids));
    for (HWND kid : kids) {
      LRESULT lr2 = SendMessageW(kid, WM_GETOBJECT, 0, static_cast<LPARAM>(OBJID_CLIENT));
      wchar_t cls[128] = {0};
      GetClassNameW(kid, cls, 127);
      printf("poke kid cls=\"%s\" -> 0x%llx\n", WideToUtf8(cls).c_str(), static_cast<unsigned long long>(lr2));
    }
    for (int i = 1; i <= 6; ++i) {
      pump(500);
      char lbl[64];
      snprintf(lbl, sizeof(lbl), "after-poke+%dms", i * 500);
      if (counts(lbl) > 0) break;
    }
  }

  // 枚举子 HWND：Chromium 的真实无障碍树通常挂在渲染子窗口上
  {
    std::vector<HWND> kids;
    EnumChildWindows(hwnd, [](HWND h, LPARAM lp) -> BOOL {
      reinterpret_cast<std::vector<HWND>*>(lp)->push_back(h);
      return TRUE;
    }, reinterpret_cast<LPARAM>(&kids));
    printf("child hwnds=%zu\n", kids.size());
    int scanned = 0;
    for (HWND kid : kids) {
      if (scanned >= 12) break;
      wchar_t cls[128] = {0};
      GetClassNameW(kid, cls, 127);
      wchar_t txt[128] = {0};
      GetWindowTextW(kid, txt, 127);
      IUIAutomationElement* kr = nullptr;
      int all = -1, edits = -1;
      if (SUCCEEDED(uia->ElementFromHandle(kid, &kr)) && kr) {
        IUIAutomationElementArray* a = nullptr;
        if (trueCond && SUCCEEDED(kr->FindAll(TreeScope_Descendants, trueCond, &a)) && a) {
          a->get_Length(&all);
          a->Release();
        }
        a = nullptr;
        if (editCond && SUCCEEDED(kr->FindAll(TreeScope_Descendants, editCond, &a)) && a) {
          a->get_Length(&edits);
          a->Release();
        }
        kr->Release();
      }
      printf("  kid[%d] cls=\"%s\" text=\"%s\" visible=%d desc=%d edits=%d\n", scanned,
             WideToUtf8(cls).c_str(), WideToUtf8(txt).c_str(),
             IsWindowVisible(kid) ? 1 : 0, all, edits);
      ++scanned;
      if (edits > 0) break;
    }
  }
  {
    UiaListener listener(uia);
    printf("listener hr=0x%08lx\n", static_cast<unsigned long>(listener.hr()));
    for (int i = 1; i <= 5; ++i) {
      pump(400);
      char lbl[64];
      snprintf(lbl, sizeof(lbl), "after-listener+%dms", i * 400);
      if (counts(lbl) > 0) break;
    }
    ProbeOutcome o = DoProbe(uia, hwnd);
    printf("probe ok=%d via=%s tries=%d reason=%s value=%s\n", o.ok ? 1 : 0, o.via.c_str(), o.tries,
           o.reason.c_str(), o.value.c_str());
  }
  if (editCond) editCond->Release();
  if (trueCond) trueCond->Release();

  // 实验一：UIA3 客户端（CUIAutomation8）
  {
    IUIAutomation* u3 = nullptr;
    HRESULT h3 = CoCreateInstance(CLSID_CUIAutomation8, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&u3));
    int a = -1, e = -1;
    CountTree(u3, hwnd, a, e);
    printf("uia3 hr=0x%08lx descendants=%d edits=%d\n", static_cast<unsigned long>(h3), a, e);
    if (u3) u3->Release();
  }

  // 实验二：系统“读屏软件”标志（Chromium 通过 SPI_GETSCREENREADER 判断是否存在 AT）
  {
    BOOL prev = FALSE;
    SystemParametersInfoW(SPI_GETSCREENREADER, 0, &prev, 0);
    printf("screenreader-before=%d\n", prev ? 1 : 0);
    if (!prev) {
      SystemParametersInfoW(SPI_SETSCREENREADER, TRUE, nullptr, SPIF_SENDCHANGE);
      for (int i = 1; i <= 6; ++i) {
        pump(500);
        int a = -1, e = -1;
        CountTree(uia, hwnd, a, e);
        printf("after-screenreader+%dms descendants=%d edits=%d\n", i * 500, a, e);
        if (e > 0) break;
      }
      SystemParametersInfoW(SPI_SETSCREENREADER, static_cast<BOOL>(prev), nullptr, SPIF_SENDCHANGE);
      printf("screenreader restored\n");
    }
  }

  uia->Release();
  if (SUCCEEDED(hrCo)) CoUninitialize();
  return 0;
}

// ---------- MSAA 诊断（oleacc） ----------

std::wstring VariantStr(VARIANT* v) {
  if (v && v->vt == VT_BSTR && v->bstrVal) return std::wstring(v->bstrVal, SysStringLen(v->bstrVal));
  return std::wstring();
}

std::wstring AccProp(IAccessible* acc, long childId, int which) {
  if (!acc) return std::wstring();
  VARIANT ch;
  VariantInit(&ch);
  ch.vt = VT_I4;
  ch.lVal = childId;
  BSTR b = nullptr;
  HRESULT hr = which == 0 ? acc->get_accName(ch, &b) : acc->get_accValue(ch, &b);
  VariantClear(&ch);
  std::wstring out;
  if (SUCCEEDED(hr) && b) {
    out.assign(b, SysStringLen(b));
    SysFreeString(b);
  }
  return out;
}

long AccRole(IAccessible* acc, long childId) {
  if (!acc) return -1;
  VARIANT ch;
  VariantInit(&ch);
  ch.vt = VT_I4;
  ch.lVal = childId;
  VARIANT r;
  VariantInit(&r);
  long role = -1;
  if (SUCCEEDED(acc->get_accRole(ch, &r)) && r.vt == VT_I4) role = r.lVal;
  VariantClear(&r);
  VariantClear(&ch);
  return role;
}

struct MsaaCtx {
  int visited = 0;
  int maxDepth = 9;
  int maxNodes = 800;
  int urlHits = 0;
  std::wstring firstUrl;
};

void MsaaPrint(long role, const std::wstring& name, const std::wstring& value, int depth, MsaaCtx& ctx) {
  const std::string v8 = WideToUtf8(value);
  const bool urlLike = LooksLikeUrl(v8);
  if (urlLike) {
    ++ctx.urlHits;
    if (ctx.firstUrl.empty()) ctx.firstUrl = value;
  }
  if (value.empty() && role != ROLE_SYSTEM_TEXT) return;
  std::string n8 = WideToUtf8(name);
  if (n8.size() > 40) n8.resize(40);
  std::string val = v8;
  if (val.size() > 70) val.resize(70);
  printf("  d=%d role=0x%lx name=\"%s\" value=\"%s\" urlLike=%d\n", depth, role, n8.c_str(), val.c_str(),
         urlLike ? 1 : 0);
}

void MsaaWalk(IAccessible* acc, int depth, MsaaCtx& ctx) {
  if (!acc || depth > ctx.maxDepth || ctx.visited > ctx.maxNodes) return;
  ++ctx.visited;
  MsaaPrint(AccRole(acc, CHILDID_SELF), AccProp(acc, CHILDID_SELF, 0), AccProp(acc, CHILDID_SELF, 1), depth, ctx);

  long n = 0;
  if (FAILED(acc->get_accChildCount(&n)) || n <= 0) return;
  if (n > 400) n = 400;
  VARIANT* arr = new VARIANT[static_cast<size_t>(n)];
  long obtained = 0;
  HRESULT hr = AccessibleChildren(acc, 0, n, arr, &obtained);
  if (SUCCEEDED(hr)) {
    for (long i = 0; i < obtained; ++i) {
      if (arr[i].vt == VT_DISPATCH && arr[i].pdispVal) {
        IAccessible* child = nullptr;
        if (SUCCEEDED(arr[i].pdispVal->QueryInterface(IID_IAccessible, reinterpret_cast<void**>(&child))) && child) {
          MsaaWalk(child, depth + 1, ctx);
          child->Release();
        }
      } else if (arr[i].vt == VT_I4) {
        const long id = arr[i].lVal;
        MsaaPrint(AccRole(acc, id), AccProp(acc, id, 0), AccProp(acc, id, 1), depth + 1, ctx);
      }
    }
  }
  for (long i = 0; i < obtained; ++i) VariantClear(&arr[i]);
  delete[] arr;
}

int RunMsaa(HWND hwnd) {
  if (!hwnd) hwnd = ForegroundWindowHandle();
  printf("msaa hwnd=%p title=%s\n", reinterpret_cast<void*>(hwnd), WideToUtf8(WindowTitle(hwnd)).c_str());
  HRESULT hrCo = CoInitializeEx(nullptr, COINIT_MULTITHREADED);

  // 目标窗口 + 全部子窗口（Chromium 把界面树挂在 "Intermediate D3D Window" 子窗口上）
  std::vector<HWND> targets;
  targets.push_back(hwnd);
  {
    struct Collector {
      std::vector<HWND>* out;
      static BOOL CALLBACK Proc(HWND h, LPARAM lp) {
        auto* self = reinterpret_cast<Collector*>(lp);
        self->out->push_back(h);
        return TRUE;
      }
    };
    Collector c{&targets};
    EnumChildWindows(hwnd, &Collector::Proc, reinterpret_cast<LPARAM>(&c));
  }
  for (HWND t : targets) {
    wchar_t cls[128] = {0};
    GetClassName(t, cls, 128);
    printf("=== probe hwnd=%p class=\"%s\" ===\n", reinterpret_cast<void*>(t), WideToUtf8(cls).c_str());
    IAccessible* acc = nullptr;
    HRESULT hr = AccessibleObjectFromWindow(t, OBJID_CLIENT, IID_IAccessible, reinterpret_cast<void**>(&acc));
    printf("  AccessibleObjectFromWindow hr=0x%08lx acc=%p\n", static_cast<unsigned long>(hr),
           reinterpret_cast<void*>(acc));
    if (acc) {
      MsaaCtx ctx;
      ctx.maxNodes = 600;
      MsaaWalk(acc, 0, ctx);
      printf("  visited=%d urlHits=%d firstUrl=%s\n", ctx.visited, ctx.urlHits, WideToUtf8(ctx.firstUrl).c_str());
      acc->Release();
    }
  }
  if (SUCCEEDED(hrCo)) CoUninitialize();
  return 0;
}

int RunBench(int n) {  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  IUIAutomation* uia = nullptr;
  HRESULT hr = CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&uia));
  if (FAILED(hr) || !uia) {
    printf("{\"ok\":false,\"reason\":\"uia-init\"}\n");
    CoUninitialize();
    return 2;
  }
  std::vector<long long> lat;
  int okCount = 0;
  for (int i = 0; i < n; ++i) {
    HWND fg = ForegroundWindowHandle();
    const long long t0 = NowMs();
    ProbeOutcome o = DoProbe(uia, fg);
    const long long ms = NowMs() - t0;
    lat.push_back(ms);
    if (o.ok && LooksLikeUrl(o.value)) ++okCount;
    Sleep(120);
  }
  uia->Release();
  CoUninitialize();
  if (lat.empty()) {
    printf("{\"ok\":false,\"reason\":\"empty\"}\n");
    return 3;
  }
  std::sort(lat.begin(), lat.end());
  const size_t p = static_cast<size_t>(lat.size() * 0.95);
  long long sum = 0;
  for (long long v : lat) sum += v;
  printf("{\"ok\":true,\"n\":%d,\"urlOk\":%d,\"min\":%lld,\"p50\":%lld,\"p95\":%lld,\"max\":%lld,\"avg\":%.1f}\n",
         n, okCount, lat.front(), lat[lat.size() / 2], lat[std::min(p, lat.size() - 1)], lat.back(),
         static_cast<double>(sum) / lat.size());
  return 0;
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  bool selftest = false, dump = false, diag = false, sta = false, msaa = false, walk = false, listenTest = false;
  int bench = 0;
  unsigned long long targetHwnd = 0;
  for (int i = 1; i < argc; ++i) {
    if (wcscmp(argv[i], L"--verbose") == 0) g_verbose = true;
    else if (wcscmp(argv[i], L"--selftest") == 0) selftest = true;
    else if (wcscmp(argv[i], L"--dump") == 0) dump = true;
    else if (wcscmp(argv[i], L"--diag") == 0) diag = true;
    else if (wcscmp(argv[i], L"--msaa") == 0) msaa = true;
    else if (wcscmp(argv[i], L"--walk") == 0) walk = true;
    else if (wcscmp(argv[i], L"--listen-test") == 0) listenTest = true;
    else if (wcscmp(argv[i], L"--sta") == 0) sta = true;
    else if (wcscmp(argv[i], L"--hwnd") == 0 && i + 1 < argc) targetHwnd = _wcstoui64(argv[i + 1], nullptr, 10);
    else if (wcscmp(argv[i], L"--bench") == 0 && i + 1 < argc) bench = _wtoi(argv[i + 1]);
  }
  HWND target = reinterpret_cast<HWND>(static_cast<uintptr_t>(targetHwnd));
  if (selftest) return RunSelftest(target);
  if (dump) return RunDump(target);
  if (diag) return RunDiag(target, sta);
  if (msaa) return RunMsaa(target);
  if (walk) return RunWalk(target);
  if (listenTest) return RunListenTest(target);
  if (bench > 0) return RunBench(bench);

  std::thread uia(UiaThreadProc);
  std::thread watchdog(WatchdogThreadProc);
  StdinThreadProc();

  {
    std::lock_guard<std::mutex> lk(g_qMu);
    g_stop = true;
  }
  g_qCv.notify_all();
  uia.join();
  EmitBye("shutdown");
  if (watchdog.joinable()) watchdog.detach();  // 看门狗在 g_stop 后 150ms 内自然退出
  fflush(nullptr);
  return 0;
}
