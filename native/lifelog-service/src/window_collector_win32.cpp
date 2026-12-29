#define WIN32_LEAN_AND_MEAN
#include "window_collector_win32.h"
#include <algorithm>
#include <utility>
#include <vector>

namespace lifelog {
namespace {
constexpr UINT kEventMessage=WM_APP+45;
constexpr UINT_PTR kTimer=1;
const wchar_t* kClass=L"LifeLogBackgroundWindowCollector";
WindowCollectorWin32* instance=nullptr; // WinEvent callbacks are delivered on the installing thread.
std::int64_t nowMs(){FILETIME f;GetSystemTimePreciseAsFileTime(&f);ULARGE_INTEGER t;t.LowPart=f.dwLowDateTime;t.HighPart=f.dwHighDateTime;return static_cast<std::int64_t>(t.QuadPart/10000ULL-11644473600000ULL);}
std::string utf8(const std::wstring& s){if(s.empty())return {};int n=WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,s.data(),static_cast<int>(s.size()),nullptr,0,nullptr,nullptr);if(!n)return {};std::string out(static_cast<std::size_t>(n),'\0');if(!WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,s.data(),static_cast<int>(s.size()),out.data(),n,nullptr,nullptr))return {};return out;}
std::wstring processName(DWORD pid){
  HANDLE p=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid);if(!p)return {};
  std::vector<wchar_t> buf(32768);DWORD len=static_cast<DWORD>(buf.size());
  const bool ok=QueryFullProcessImageNameW(p,0,buf.data(),&len)!=FALSE;CloseHandle(p);
  if(!ok||!len)return {};std::wstring value(buf.data(),len);auto pos=value.find_last_of(L"\\/");return pos==std::wstring::npos?value:value.substr(pos+1);
}
}
WindowCollectorWin32::WindowCollectorWin32(Sample sample,Gap gap):sample_(std::move(sample)),gap_(std::move(gap)){}
WindowCollectorWin32::~WindowCollectorWin32(){stop();}
bool WindowCollectorWin32::start(){
  if(started_)return true;if(instance||!sample_||!gap_)return false;
  WNDCLASSW wc={};wc.lpfnWndProc=windowProc;wc.hInstance=GetModuleHandleW(nullptr);wc.lpszClassName=kClass;
  if(!RegisterClassW(&wc)&&GetLastError()!=ERROR_CLASS_ALREADY_EXISTS)return false;
  window_=CreateWindowW(kClass,L"",0,0,0,0,0,HWND_MESSAGE,nullptr,wc.hInstance,this);if(!window_)return false;
  instance=this;
  foreground_=SetWinEventHook(EVENT_SYSTEM_FOREGROUND,EVENT_SYSTEM_FOREGROUND,nullptr,eventProc,0,0,WINEVENT_OUTOFCONTEXT|WINEVENT_SKIPOWNPROCESS);
  title_=SetWinEventHook(EVENT_OBJECT_NAMECHANGE,EVENT_OBJECT_NAMECHANGE,nullptr,eventProc,0,0,WINEVENT_OUTOFCONTEXT|WINEVENT_SKIPOWNPROCESS);
  if(!foreground_||!title_||!SetTimer(window_,kTimer,5000,nullptr)){stop();return false;}
  started_=true;sample("native-startup");return true;
}
void WindowCollectorWin32::stop(){
  started_=false;if(foreground_)UnhookWinEvent(foreground_);if(title_)UnhookWinEvent(title_);foreground_=title_=nullptr;
  if(instance==this)instance=nullptr;
  if(window_){KillTimer(window_,kTimer);DestroyWindow(window_);window_=nullptr;}
}
void WindowCollectorWin32::setActivity(const ActivitySnapshot& state){
  const auto previous=state_.state;state_=state;
  if(state.suspended){gap(activityName(state.state));return;}
  if(started_ && (previous!=state.state || previous==Activity::Locked || previous==Activity::Sleeping || previous==Activity::Paused)) sample("native-state");
}
void WindowCollectorWin32::gap(const char* reason){if(gap_){try{gap_(reason);}catch(...){}}}
void WindowCollectorWin32::sample(const char* source){
  if(!started_||state_.suspended)return;
  HWND fg=GetForegroundWindow();if(!fg){gap("foreground-unavailable");return;}
  DWORD pid=0;GetWindowThreadProcessId(fg,&pid);if(!pid||pid==GetCurrentProcessId()){gap("foreground-unavailable");return;}
  const int length=std::max(0,std::min(GetWindowTextLengthW(fg),512));std::vector<wchar_t> title(static_cast<std::size_t>(length)+1,L'\0');
  if(length) GetWindowTextW(fg,title.data(),length+1);
  auto app=processName(pid);DWORD verified=0;GetWindowThreadProcessId(fg,&verified);
  if(GetForegroundWindow()!=fg||verified!=pid){gap("foreground-changed");return;}
  WindowObservation s;s.ts=nowMs();s.windowId=static_cast<std::int64_t>(reinterpret_cast<std::uintptr_t>(fg));s.pid=pid;
  s.title=utf8(std::wstring(title.data()));s.app=utf8(app);s.state=activityName(state_.state);s.source=source;s.quality=app.empty()?"unknown":"high";
  try{sample_(s);}catch(...){gap("sample-callback-error");}
}
void CALLBACK WindowCollectorWin32::eventProc(HWINEVENTHOOK,DWORD event,HWND hwnd,LONG object,LONG child,DWORD,DWORD){
  if(!instance||!instance->window_||!hwnd||object!=OBJID_WINDOW||child!=CHILDID_SELF)return;
  if(event==EVENT_OBJECT_NAMECHANGE){HWND fg=GetForegroundWindow();if(!fg||(hwnd!=fg&&GetAncestor(hwnd,GA_ROOT)!=fg))return;}
  PostMessageW(instance->window_,kEventMessage,event,reinterpret_cast<LPARAM>(hwnd));
}
LRESULT CALLBACK WindowCollectorWin32::windowProc(HWND hwnd,UINT msg,WPARAM wp,LPARAM lp){
  auto self=reinterpret_cast<WindowCollectorWin32*>(GetWindowLongPtrW(hwnd,GWLP_USERDATA));
  if(msg==WM_NCCREATE){self=static_cast<WindowCollectorWin32*>(reinterpret_cast<CREATESTRUCTW*>(lp)->lpCreateParams);self->window_=hwnd;SetWindowLongPtrW(hwnd,GWLP_USERDATA,reinterpret_cast<LONG_PTR>(self));}
  return self?self->message(msg,wp,lp):DefWindowProcW(hwnd,msg,wp,lp);
}
LRESULT WindowCollectorWin32::message(UINT msg,WPARAM wp,LPARAM lp){
  if(msg==WM_TIMER&&wp==kTimer){sample("native-poll");return 0;}
  if(msg==kEventMessage){
    const auto now=GetTickCount64();auto& last=wp==EVENT_SYSTEM_FOREGROUND?lastForeground_:lastTitle_;
    const auto throttle=wp==EVENT_SYSTEM_FOREGROUND?150ULL:300ULL;
    if(!last||now-last>=throttle){last=now;sample(wp==EVENT_SYSTEM_FOREGROUND?"native-foreground":"native-title");}return 0;
  }
  return DefWindowProcW(window_,msg,wp,lp);
}
}  // namespace lifelog
