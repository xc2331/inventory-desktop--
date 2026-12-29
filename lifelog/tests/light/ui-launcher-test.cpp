#include "../../../native/lifelog-service/src/ui_launcher_win32.h"
#include <windows.h>
#include <cassert>
#include <cstdio>
int wmain(int argc,wchar_t** argv){
  if(argc!=3)return 2;lifelog::UiLauncherWin32 launcher(argv[1],argv[2]);
  assert(launcher.launchOrShow()==lifelog::UiLaunchResult::Started);const auto first=launcher.processId();
  auto marker=std::wstring(argv[2])+L"\\fixture-started.txt";for(int i=0;i<100&&GetFileAttributesW(marker.c_str())==INVALID_FILE_ATTRIBUTES;++i)Sleep(50);
  assert(GetFileAttributesW(marker.c_str())!=INVALID_FILE_ATTRIBUTES);
  const auto again=launcher.launchOrShow();assert(again==lifelog::UiLaunchResult::Existing || again==lifelog::UiLaunchResult::Starting);assert(launcher.processId()==first);
  bool requested=false;for(int i=0;i<100&&!requested;++i){requested=launcher.requestClose();if(!requested)Sleep(50);}assert(requested);
  for(int i=0;i<100&&!launcher.exited();++i)Sleep(50);assert(launcher.exited());
  std::puts("PASS folder UI launcher, quoted profile, single child and graceful close");return 0;
}
