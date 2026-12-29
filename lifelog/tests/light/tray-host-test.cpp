#include "../../../native/lifelog-service/src/tray_host_win32.h"
#include <cassert>
#include <cstdio>
int main(){
  int opens=0,exits=0;lifelog::TrayHostWin32 tray([&]{++opens;},[&]{++exits;});
  if(!tray.start(L"",L"LifeLog isolated test")){std::fputs("tray unavailable\n",stderr);return 3;}
  SendMessageW(tray.window(),lifelog::TrayHostWin32::kOpenMessage,0,0);
  SendMessageW(tray.window(),lifelog::TrayHostWin32::kExitMessage,0,0);
  assert(opens==1 && exits==1);tray.stop();assert(tray.window()==nullptr);
  std::puts("PASS native tray lifecycle and open/exit dispatch");
}
