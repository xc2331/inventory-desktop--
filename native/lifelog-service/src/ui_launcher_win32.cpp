#define WIN32_LEAN_AND_MEAN
#include "ui_launcher_win32.h"
#include <filesystem>
#include <utility>
#include <vector>

namespace lifelog {
namespace {
std::wstring quote(const std::wstring& arg){
  std::wstring result=L"\"";std::size_t slashes=0;
  for(wchar_t c:arg){if(c==L'\\'){++slashes;continue;}if(c==L'"'){result.append(slashes*2+1,L'\\');result.push_back(c);slashes=0;continue;}result.append(slashes,L'\\');slashes=0;result.push_back(c);}
  result.append(slashes*2,L'\\');result.push_back(L'"');return result;
}
struct Search {DWORD pid;HWND found=nullptr;};
BOOL CALLBACK findWindow(HWND h,LPARAM p){auto* s=reinterpret_cast<Search*>(p);DWORD pid=0;GetWindowThreadProcessId(h,&pid);if(pid==s->pid && IsWindowVisible(h) && !GetWindow(h,GW_OWNER)){s->found=h;return FALSE;}return TRUE;}
}
UiLauncherWin32::UiLauncherWin32(std::wstring executable,std::wstring profileDir):executable_(std::move(executable)),profileDir_(std::move(profileDir)){}
UiLauncherWin32::~UiLauncherWin32(){if(process_)CloseHandle(process_);}
bool UiLauncherWin32::exited() const{return !process_||WaitForSingleObject(process_,0)==WAIT_OBJECT_0;}
UiLaunchResult UiLauncherWin32::launchOrShow(){
  if(process_&&!exited()){
    Search search{processId_};EnumWindows(findWindow,reinterpret_cast<LPARAM>(&search));
    if(!search.found)return UiLaunchResult::Starting;
    ShowWindow(search.found,IsIconic(search.found)?SW_RESTORE:SW_SHOW);SetForegroundWindow(search.found);return UiLaunchResult::Existing;
  }
  if(process_){CloseHandle(process_);process_=nullptr;processId_=0;}
  const std::filesystem::path executable(executable_),profile(profileDir_);
  if(!executable.is_absolute()||!profile.is_absolute())return UiLaunchResult::Error;
  const DWORD attributes=GetFileAttributesW(executable_.c_str());
  if(attributes==INVALID_FILE_ATTRIBUTES||(attributes&FILE_ATTRIBUTE_DIRECTORY))return UiLaunchResult::Error;
  std::wstring command=quote(executable_)+L" "+quote(L"--user-data-dir="+profileDir_);
  std::vector<wchar_t> mutableCommand(command.begin(),command.end());mutableCommand.push_back(L'\0');
  STARTUPINFOW startup={};startup.cb=sizeof(startup);PROCESS_INFORMATION info={};
  const auto cwd=executable.parent_path().wstring();
  if(!CreateProcessW(executable_.c_str(),mutableCommand.data(),nullptr,nullptr,FALSE,0,nullptr,cwd.c_str(),&startup,&info))return UiLaunchResult::Error;
  CloseHandle(info.hThread);process_=info.hProcess;processId_=info.dwProcessId;return UiLaunchResult::Started;
}
bool UiLauncherWin32::requestClose(){
  if(!process_||exited())return true;
  Search search{processId_};EnumWindows(findWindow,reinterpret_cast<LPARAM>(&search));
  return search.found && PostMessageW(search.found,WM_CLOSE,0,0)!=FALSE;
}
}  // namespace lifelog
