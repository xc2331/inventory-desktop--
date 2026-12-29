#pragma once
#include <string>
#include <windows.h>

namespace lifelog {
enum class UiLaunchResult { Started, Existing, Starting, Error };
// Launches an already-unpacked Electron executable without a shell. It never
// forcibly terminates the UI; the host must handle unsaved work and graceful exit.
class UiLauncherWin32 {
 public:
  UiLauncherWin32(std::wstring executable,std::wstring profileDir);
  ~UiLauncherWin32();
  UiLauncherWin32(const UiLauncherWin32&)=delete;
  UiLauncherWin32& operator=(const UiLauncherWin32&)=delete;
  UiLaunchResult launchOrShow();
  bool requestClose();
  bool exited() const;
  DWORD processId() const{return processId_;}
 private:
  std::wstring executable_,profileDir_;
  HANDLE process_=nullptr;
  DWORD processId_=0;
};
}  // namespace lifelog
