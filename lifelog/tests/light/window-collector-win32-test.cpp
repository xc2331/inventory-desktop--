#include "../../../native/lifelog-service/src/window_collector_win32.h"
#include <windows.h>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <thread>
#include <vector>
using namespace lifelog;
int wmain(int argc,wchar_t** argv){
  if(argc!=2)return 2;const DWORD fixture=wcstoul(argv[1],nullptr,10);if(!fixture)return 2;
  WindowTimeline timeline("fixture",200,6000);int samples=0,titles=0;
  WindowCollectorWin32 collector([&](const WindowObservation& s){
    // Only synthetic fixture content is retained by this test.
    if(s.pid!=fixture || s.title.rfind("LifeLog 12B Fixture",0)!=0)return;
    if(timeline.observe(s)){++samples;if(s.source=="native-title")++titles;}
  },[&](const std::string& reason){timeline.suspend(reason);});
  ActivitySnapshot state;state.state=Activity::Active;collector.setActivity(state);
  if(!collector.start())return 3;
  const DWORD thread=GetCurrentThreadId();
  std::thread timer([thread]{Sleep(16000);PostThreadMessageW(thread,WM_QUIT,0,0);});
  MSG msg;while(GetMessageW(&msg,nullptr,0,0)>0){TranslateMessage(&msg);DispatchMessageW(&msg);}
  collector.stop();timer.join();timeline.finish();std::vector<WindowInterval> intervals;
  timeline.flush([&](const WindowInterval& w){intervals.push_back(w);return true;});
  bool onlyFixture=true;for(const auto& w:intervals)if(w.pid!=fixture || w.title.rfind("LifeLog 12B Fixture",0)!=0)onlyFixture=false;
  std::printf("samples=%d title_events=%d intervals=%zu only_fixture=%d\n",samples,titles,intervals.size(),onlyFixture?1:0);
  return samples>=2&&titles>=1&&onlyFixture?0:4;
}
