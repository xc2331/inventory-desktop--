#pragma once
#include <functional>
#include <string>
#include <windows.h>
#include <shellapi.h>

namespace lifelog {
// Owns a hidden top-level window and tray icon on the caller's message thread.
class TrayHostWin32 {
 public:
  static constexpr UINT kOpenMessage=WM_APP+52;
  static constexpr UINT kExitMessage=WM_APP+53;
  using Callback=std::function<void()>;
  TrayHostWin32(Callback open,Callback exit);
  ~TrayHostWin32();
  TrayHostWin32(const TrayHostWin32&)=delete;
  TrayHostWin32& operator=(const TrayHostWin32&)=delete;
  bool start(const std::wstring& iconPath,const std::wstring& tooltip);
  void stop();
  HWND window() const{return window_;}
 private:
  static LRESULT CALLBACK windowProc(HWND,UINT,WPARAM,LPARAM);
  LRESULT message(UINT,WPARAM,LPARAM);
  bool addIcon();
  void menu();
  void invoke(const Callback& callback);
  Callback open_,exit_;HWND window_=nullptr;HICON icon_=nullptr;bool ownIcon_=false,iconAdded_=false;
  UINT taskbarCreated_=0;NOTIFYICONDATAW iconData_={};
};
}  // namespace lifelog
