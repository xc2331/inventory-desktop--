#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#include "tray_host_win32.h"
#include <cwchar>
#include <utility>

namespace lifelog {
namespace {constexpr UINT kNotify=WM_APP+51;constexpr UINT kOpen=1,kExit=2;const wchar_t* kClass=L"LifeLogBackgroundTrayHost";}
TrayHostWin32::TrayHostWin32(Callback open,Callback exit):open_(std::move(open)),exit_(std::move(exit)){}
TrayHostWin32::~TrayHostWin32(){stop();}
bool TrayHostWin32::start(const std::wstring& iconPath,const std::wstring& tooltip){
  if(window_)return true;if(!open_||!exit_)return false;
  WNDCLASSW wc={};wc.lpfnWndProc=windowProc;wc.hInstance=GetModuleHandleW(nullptr);wc.lpszClassName=kClass;
  if(!RegisterClassW(&wc)&&GetLastError()!=ERROR_CLASS_ALREADY_EXISTS)return false;
  window_=CreateWindowW(kClass,L"",WS_OVERLAPPED,0,0,0,0,nullptr,nullptr,wc.hInstance,this);if(!window_)return false;
  taskbarCreated_=RegisterWindowMessageW(L"TaskbarCreated");
  if(!iconPath.empty()){icon_=static_cast<HICON>(LoadImageW(nullptr,iconPath.c_str(),IMAGE_ICON,GetSystemMetrics(SM_CXSMICON),GetSystemMetrics(SM_CYSMICON),LR_LOADFROMFILE));ownIcon_=icon_!=nullptr;}
  if(!icon_)icon_=LoadIconW(nullptr,IDI_APPLICATION);
  if(!icon_){stop();return false;}
  iconData_={};iconData_.cbSize=sizeof(iconData_);iconData_.hWnd=window_;iconData_.uID=1;iconData_.uFlags=NIF_MESSAGE|NIF_ICON|NIF_TIP;
  iconData_.uCallbackMessage=kNotify;iconData_.hIcon=icon_;wcsncpy_s(iconData_.szTip,tooltip.c_str(),_TRUNCATE);
  if(!addIcon()){stop();return false;}return true;
}
bool TrayHostWin32::addIcon(){
  iconAdded_=Shell_NotifyIconW(NIM_ADD,&iconData_)!=FALSE;if(!iconAdded_)return false;
  iconData_.uVersion=NOTIFYICON_VERSION_4;Shell_NotifyIconW(NIM_SETVERSION,&iconData_);return true;
}
void TrayHostWin32::stop(){
  if(iconAdded_)Shell_NotifyIconW(NIM_DELETE,&iconData_);iconAdded_=false;
  if(window_){DestroyWindow(window_);window_=nullptr;}
  if(ownIcon_&&icon_)DestroyIcon(icon_);icon_=nullptr;ownIcon_=false;
}
void TrayHostWin32::invoke(const Callback& callback){if(callback){try{callback();}catch(...){}}}
void TrayHostWin32::menu(){
  HMENU m=CreatePopupMenu();if(!m)return;AppendMenuW(m,MF_STRING,kOpen,L"打开主界面");AppendMenuW(m,MF_SEPARATOR,0,nullptr);AppendMenuW(m,MF_STRING,kExit,L"退出");
  POINT p={};GetCursorPos(&p);SetForegroundWindow(window_);const auto selected=TrackPopupMenu(m,TPM_RETURNCMD|TPM_NONOTIFY|TPM_RIGHTBUTTON,p.x,p.y,0,window_,nullptr);DestroyMenu(m);PostMessageW(window_,WM_NULL,0,0);
  if(selected==kOpen)invoke(open_);else if(selected==kExit)invoke(exit_);
}
LRESULT CALLBACK TrayHostWin32::windowProc(HWND hwnd,UINT msg,WPARAM wp,LPARAM lp){
  auto self=reinterpret_cast<TrayHostWin32*>(GetWindowLongPtrW(hwnd,GWLP_USERDATA));
  if(msg==WM_NCCREATE){self=static_cast<TrayHostWin32*>(reinterpret_cast<CREATESTRUCTW*>(lp)->lpCreateParams);self->window_=hwnd;SetWindowLongPtrW(hwnd,GWLP_USERDATA,reinterpret_cast<LONG_PTR>(self));}
  return self?self->message(msg,wp,lp):DefWindowProcW(hwnd,msg,wp,lp);
}
LRESULT TrayHostWin32::message(UINT msg,WPARAM wp,LPARAM lp){
  if(taskbarCreated_ && msg==taskbarCreated_){iconAdded_=false;addIcon();return 0;}
  if(msg==kOpenMessage){invoke(open_);return 0;}if(msg==kExitMessage){invoke(exit_);return 0;}
  if(msg==kNotify){const UINT event=LOWORD(lp);if(event==WM_LBUTTONDBLCLK || event==NIN_KEYSELECT)invoke(open_);else if(event==WM_CONTEXTMENU)menu();return 0;}
  return DefWindowProcW(window_,msg,wp,lp);
}
}  // namespace lifelog
