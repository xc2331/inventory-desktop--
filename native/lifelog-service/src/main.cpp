#define NOMINMAX
#include "activity_monitor_win32.h"
#include "window_collector_win32.h"
#include "collector_ownership.h"
#include "file_ingest.h"
#include "control_pipe.h"
#include "pipe_name.h"
#include "tray_host_win32.h"
#include "ui_launcher_win32.h"
#include "extras.h"
#include <filesystem>
#include <fstream>
#include <chrono>
#include <mutex>
#include <set>
using namespace lifelog;
namespace fs=std::filesystem;
static int64_t stamp(){return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();}
int wmain(int argc,wchar_t** a) try {
 if(argc==2)return auxiliary(argc,a);
 const bool pausedStart=argc==6 && std::wstring(a[5])==L"--paused";
 if(argc!=5&&!pausedStart)return 2;
 fs::path db=a[1],profile=a[3],config=profile/L"lifelog-roots.txt";
 auto dir=db.parent_path().wstring();
 CollectorOwnership lock;
 if(lock.acquire(dir)!=OwnershipResult::Acquired)return 3;
 CollectorStore store(db.wstring());
 auto start=stamp();
 store.recoverAbandonedNativeSessions(start);
 auto id="native-"+std::to_string(start)+"-"+std::to_string(GetCurrentProcessId());
 store.startSession(id,start);
 UiLauncherWin32 ui(a[2],profile.wstring());
 WindowTimeline timeline(id);
 Extras extras(db,profile,a[2],id);
 std::vector<std::unique_ptr<FileIngest>> files;
 bool healthy=true,quit=false,detached=false;
 std::string state;
 int seq=0;
 auto stopFiles=[&]{
   for(auto& f:files){
     f->stop();
     while(f->pending())if(!f->flush(store))throw std::runtime_error("file flush");
   }
   files.clear();
 };
 auto reload=[&]{
   stopFiles();
   if(state!="active" && state!="idle")return;
   std::ifstream in(config);
   std::set<fs::path> roots;
   for(std::string s;std::getline(in,s);){
     auto root=fs::u8path(s);
     if(!root.is_absolute()||!roots.insert(root).second)continue;
     auto f=std::make_unique<FileIngest>(id);
     if(f->start(root.wstring()))files.push_back(std::move(f));
     else healthy=false;
   }
 };
 auto flush=[&]{
   while(timeline.pending())if(!timeline.flushBatch([&](auto& rows){store.writeWindows(rows);return true;}))throw std::runtime_error("flush");
 };
 WindowCollectorWin32 windows([&](auto& w){extras.sample(w);if(!timeline.observe(w))healthy=false;},
 [&](auto& reason){extras.reset();if(!timeline.suspend(reason))healthy=false;});
 ActivityMonitorWin32 monitor([&](auto& s,bool){
   StateTransition t;
   t.eventId=id+"-"+std::to_string(++seq);t.previousState=state;
   state=t.state=activityName(s.state);t.ts=stamp();t.stateSince=s.since;t.awaySince=s.awaySince;
   t.idleSeconds=s.idleSeconds;t.source="native";
   windows.setActivity(s);
   try{reload();store.writeState(t);}catch(...){healthy=false;}
 },_wtoi(a[4]));
 if(!monitor.start())return 4;
 if(pausedStart)monitor.setPaused(true);
 if(!windows.start())return 4;
 TrayHostWin32 tray([&]{ui.launchOrShow();},[&]{quit=true;});
 const auto icon=fs::path(a[2]).parent_path()/L"resources/app.asar.unpacked/build/icon.ico";
 if(!tray.start(icon.wstring(),L"Family Inventory · LifeLog"))return 5;
 std::mutex mutex;
 std::string pending,status;
 auto update=[&]{
   std::lock_guard<std::mutex> guard(mutex);
   status=std::string("{\"version\":1,\"ok\":true,\"healthy\":")+(healthy?"true":"false")+
   ",\"browser\":"+(extras.browser()?"true":"false")+",\"analyzing\":"+(extras.analyzing()?"true":"false")+
   ",\"pid\":"+std::to_string(GetCurrentProcessId())+",\"files\":"+std::to_string(files.size())+",\"state\":\""+state+"\"}";
 };
 update();
 ControlPipe pipe;
 if(!pipe.start(pipeNameForDataDir(dir),[&](auto& cmd){
   std::lock_guard<std::mutex> guard(mutex);
   if(cmd!="status"){
     if(!pending.empty())return std::string("{\"version\":1,\"ok\":false}");
     pending=cmd;
   }
   return status;
 }))return 6;
 auto next=stamp();
 while(!quit){
   MsgWaitForMultipleObjects(0,nullptr,FALSE,150,QS_ALLINPUT);
   MSG m;
   while(PeekMessageW(&m,nullptr,0,0,PM_REMOVE)){
     if(m.message==WM_QUIT)quit=true;
     TranslateMessage(&m);DispatchMessageW(&m);
   }
   std::string cmd;
   {std::lock_guard<std::mutex> guard(mutex);cmd.swap(pending);}
   if(cmd=="pause"||cmd=="resume")monitor.setPaused(cmd=="pause");
   if(cmd=="show")ui.launchOrShow();
   if(cmd=="shutdown")quit=true;
   if(cmd=="detach"){detached=true;quit=true;}
   if(quit)break;
   if(cmd=="reload-config"){extras.reload();reload();}
   try{extras.tick(state);}catch(...){healthy=false;extras.reset();}
   if(stamp()>=next){
     next=stamp()+2000;
     try{
       flush();
       for(auto& f:files)if(!f->flush(store)||f->overflows())healthy=false;
       store.heartbeat(id,stamp());
     }catch(...){healthy=false;}
   }
   update();
 }
 pipe.stop();tray.stop();windows.stop();monitor.stop();stopFiles();
 timeline.finish();flush();store.closeSession(id,stamp());
 if(!detached)ui.requestClose();
 return 0;
}catch(const std::exception& e){fprintf(stderr,"%s\n",e.what());return 7;}
