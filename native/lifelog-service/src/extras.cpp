#define NOMINMAX
#include "extras.h"
#include "window_capture_win32.h"
#include <winrt/Windows.Data.Json.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winsqlite/winsqlite3.h>
#include <wincrypt.h>
#include <fstream>
#include <chrono>
#include <algorithm>
#include <iomanip>
#include <sstream>
#include <thread>
#include <ctime>
#pragma comment(lib,"windowsapp.lib")
#pragma comment(lib,"crypt32.lib")
namespace lifelog {
using namespace winrt::Windows::Data::Json;
using winrt::to_hstring;
using winrt::to_string;
namespace fs=std::filesystem;
using std::string;
using std::wstring;
namespace {
int64_t now(){return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();}
string lower(string s){for(char& c:s)if(c>='A'&&c<='Z')c+=32;return s;}
bool privateTitle(string s){
 s=lower(s);
 for(auto word:{"inprivate","incognito","private browsing","无痕","隐私浏览","私密浏览"})
   if(s.find(word)!=string::npos)return true;
 return false;
}
bool same(const WindowObservation& w){
 HWND h=(HWND)w.windowId;DWORD pid=0;
 if(!h||GetForegroundWindow()!=h||GetWindowTextLengthW(h)>512)return false;
 GetWindowThreadProcessId(h,&pid);wchar_t title[514]={};
 GetWindowTextW(h,title,514);
 return pid==w.pid&&to_string(title)==w.title;
}
struct Query {
 sqlite3_stmt* s=nullptr;
 Query(sqlite3* db,const char* sql){
   if(sqlite3_prepare_v2(db,sql,-1,&s,nullptr)!=SQLITE_OK)throw std::runtime_error(sqlite3_errmsg(db));
 }
 ~Query(){sqlite3_finalize(s);}
 void bind(int n,const string& v){if(sqlite3_bind_text(s,n,v.data(),(int)v.size(),SQLITE_TRANSIENT))throw std::runtime_error("bind");}
 void bind(int n,int64_t v){if(sqlite3_bind_int64(s,n,v))throw std::runtime_error("bind");}
 bool step(){int rc=sqlite3_step(s);if(rc!=SQLITE_DONE&&rc!=SQLITE_ROW)throw std::runtime_error("SQLite busy");return rc==SQLITE_ROW;}
 int64_t num(int i=0){return sqlite3_column_int64(s,i);}
 string str(int i=0){auto p=sqlite3_column_text(s,i);return p?(const char*)p:"";}
};
struct Child {
 std::thread inputGuard;
 HANDLE process=nullptr,read=nullptr,write=nullptr,job=nullptr;
 string output;
 int64_t expires=0;
 ~Child(){stop();}
 void stop(){
   if(process){if(WaitForSingleObject(process,0)==WAIT_TIMEOUT)TerminateProcess(process,1);WaitForSingleObject(process,200);}
   if(inputGuard.joinable())inputGuard.join();
   for(auto h:{process,read,write,job})if(h)CloseHandle(h);
   read=write=process=job=nullptr;output.clear();
 }
 bool launch(const fs::path& exe,wstring args,int timeout,bool node=false){
   stop();
   SECURITY_ATTRIBUTES sa={sizeof(sa),nullptr,TRUE};
   HANDLE in=nullptr,out=nullptr;
   if(!CreatePipe(&in,&write,&sa,0))return false;
   if(!CreatePipe(&read,&out,&sa,65536)){CloseHandle(in);stop();return false;}
   SetHandleInformation(write,HANDLE_FLAG_INHERIT,0);
   SetHandleInformation(read,HANDLE_FLAG_INHERIT,0);
   STARTUPINFOW si={sizeof(si)};si.dwFlags=STARTF_USESTDHANDLES;si.hStdInput=in;si.hStdOutput=out;si.hStdError=out;
   PROCESS_INFORMATION pi={};
   wstring cmd=L"\""+exe.wstring()+L"\" "+args;
   job=CreateJobObjectW(nullptr,nullptr);
   JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits={};
   limits.BasicLimitInformation.LimitFlags=JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
   bool ready=job&&SetInformationJobObject(job,JobObjectExtendedLimitInformation,&limits,sizeof(limits));
   if(node)SetEnvironmentVariableW(L"ELECTRON_RUN_AS_NODE",L"1");
   BOOL ok=ready&&CreateProcessW(exe.c_str(),cmd.data(),nullptr,nullptr,TRUE,CREATE_NO_WINDOW|CREATE_SUSPENDED|BELOW_NORMAL_PRIORITY_CLASS,nullptr,exe.parent_path().c_str(),&si,&pi);
   if(node)SetEnvironmentVariableW(L"ELECTRON_RUN_AS_NODE",nullptr);
   CloseHandle(in);CloseHandle(out);
   if(!ok){stop();return false;}
   process=pi.hProcess;
   ok=AssignProcessToJobObject(job,process)&&ResumeThread(pi.hThread)!=DWORD(-1);
   CloseHandle(pi.hThread);
   if(!ok){stop();return false;}
   // Remain responsive even if the SQLite writer is waiting on another process.
   if(node)inputGuard=std::thread([child=process]{
     while(WaitForSingleObject(child,100)==WAIT_TIMEOUT){
       LASTINPUTINFO input={sizeof(input)};
       bool active=!GetLastInputInfo(&input)||GetTickCount()-input.dwTime<300000;
#ifdef LIFELOG_TESTING
       if(GetEnvironmentVariableW(L"LIFELOG_TEST_IDLE",nullptr,0))active=false;
#endif
       if(active){
         TerminateProcess(child,1);
         break;
       }
     }
   });
   expires=now()+timeout;
   return true;
 }
 bool send(const string& bytes){
   DWORD n=0;return WriteFile(write,bytes.data(),(DWORD)bytes.size(),&n,nullptr)&&n==bytes.size();
 }
 bool poll(){
   if(!process)return false;
   if(now()>expires){stop();return false;}
   DWORD n=0;char buf[16384];
   while(PeekNamedPipe(read,nullptr,0,nullptr,&n,nullptr)&&n){
     if(!ReadFile(read,buf,std::min<DWORD>(n,sizeof(buf)),&n,nullptr)||!n)break;
     output.append(buf,n);
     if(output.size()>8*1024*1024){stop();return false;}
   }
   return true;
 }
};
string crypt(string& data,bool protect){
 DATA_BLOB in={(DWORD)data.size(),(BYTE*)data.data()},out={};
 BYTE tag[]="LifeLog visual cache v1";
 DATA_BLOB salt={sizeof(tag),tag};
 BOOL ok=protect?CryptProtectData(&in,L"LifeLog",&salt,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&out):
 CryptUnprotectData(&in,nullptr,&salt,nullptr,nullptr,CRYPTPROTECT_UI_FORBIDDEN,&out);
 if(!ok)return {};
 string result((char*)out.pbData,out.cbData);
 SecureZeroMemory(out.pbData,out.cbData);LocalFree(out.pbData);
 return result;
}
}
int auxiliary(int argc,wchar_t** a){
 if(argc!=2)return 2;
 auto input=GetStdHandle(STD_INPUT_HANDLE),output=GetStdHandle(STD_OUTPUT_HANDLE);
 if(GetFileType(input)!=FILE_TYPE_PIPE||GetFileType(output)!=FILE_TYPE_PIPE)return 3;
 string bytes;DWORD n;char buf[16384];
 while(ReadFile(input,buf,sizeof(buf),&n,nullptr)&&n){bytes.append(buf,n);if(bytes.size()>8388608)return 4;}
 string result;
 if(wstring(a[1])==L"--decode"){
   result=crypt(bytes,false);
 }else if(wstring(a[1])==L"--checkpoint"){
   if(bytes.empty()||bytes.size()>40000)return 9;
   result=crypt(bytes,true);
 }else if(wstring(a[1])==L"--capture"){
   auto j=JsonObject::Parse(to_hstring(bytes));
   auto title=j.GetNamedString(L"title");
   if(privateTitle(to_string(title)))return 5;
   auto img=captureForegroundJpeg((HWND)(uintptr_t)j.GetNamedNumber(L"hwnd"),(DWORD)j.GetNamedNumber(L"pid"),title.c_str(),[&]{
     LASTINPUTINFO li={sizeof(li)};return GetLastInputInfo(&li)&&GetTickCount()-li.dwTime<j.GetNamedNumber(L"idleMs");
   });
   if(img.status!=CaptureStatus::Ok||img.jpeg.empty())return 6;
   string jpg(img.jpeg.begin(),img.jpeg.end());
   result=crypt(jpg,true);
   if(result.empty())return 7;
   result=std::to_string(img.hash)+"\n"+result;
 }
 return !result.empty()&&WriteFile(output,result.data(),(DWORD)result.size(),&n,nullptr)&&n==result.size()?0:8;
}

struct Extras::Impl{
 fs::path dbPath,profile,ui,root;
 string session,auth,lastUrl;
 fs::file_time_type configTime{};
 sqlite3* db=nullptr;
 Child probe,capture,worker;
 WindowObservation current;
 int64_t stable=0,nextProbe=0,nextShot=0,nextJob=0,nextClean=0;
 bool urls=false,enabled=false;
 struct ReportOption {string kind,time;bool enabled=false;};
 std::vector<ReportOption> reports;
 string reportAuth;
 int64_t reportSkipBefore=0;
 int64_t nextReportCheck=0;
 int interval=30,limit=30,idleMs=180000,retain=24;
 std::vector<string> blocked,sensitive;
 Impl(fs::path d,fs::path p,fs::path u,string s):dbPath(d),profile(p),ui(u),root(u.parent_path()),session(s){
   winrt::init_apartment(winrt::apartment_type::single_threaded);
   if(sqlite3_open16(d.c_str(),&db)!=SQLITE_OK)throw std::runtime_error("extras db");
   sqlite3_busy_timeout(db,100);
   Query(db,"CREATE TABLE IF NOT EXISTS lifelog_capture_cache(id INTEGER PRIMARY KEY,auth TEXT NOT NULL,image BLOB NOT NULL,expires INTEGER NOT NULL)").step();
   reload();
 }
 ~Impl(){worker.stop();capture.stop();probe.stop();sqlite3_close(db);}
 void reset(){current={};stable=0;probe.stop();capture.stop();lastUrl.clear();}
 void reload(){
   reset();worker.stop();enabled=urls=false;blocked.clear();sensitive.clear();reports.clear();reportAuth.clear();reportSkipBefore=0;
   try{
     configTime=fs::last_write_time(profile/L"lifelog-native.json");
     std::ifstream f(profile/L"lifelog-native.json",std::ios::binary);
     string bytes((std::istreambuf_iterator<char>(f)),{});
     auto cfg=JsonObject::Parse(to_hstring(bytes));
     for(auto v:cfg.GetNamedArray(L"blocked"))blocked.push_back(lower(to_string(v.GetString())));
     for(auto v:cfg.GetNamedArray(L"sensitive"))sensitive.push_back(lower(to_string(v.GetString())));
     interval=int(cfg.GetNamedNumber(L"interval"));limit=int(cfg.GetNamedNumber(L"limit"));
     retain=std::clamp(int(cfg.GetNamedNumber(L"retainHours",24)),1,168);
     idleMs=int(cfg.GetNamedNumber(L"idleMs"));
     auth=to_string(cfg.GetNamedString(L"auth"));
     enabled=auth.size()==64&&interval>=2&&limit>0;
     urls=cfg.GetNamedBoolean(L"browser");
     if(cfg.HasKey(L"autoReport")){
       auto r=cfg.GetNamedObject(L"autoReport");reportAuth=to_string(r.GetNamedString(L"auth",L""));
       reportSkipBefore=static_cast<int64_t>(r.GetNamedNumber(L"skipBefore",0));
       auto schedules=r.GetNamedObject(L"schedule");
       for(auto kind:{L"day",L"week",L"month"}){
         auto option=schedules.GetNamedObject(kind);auto time=to_string(option.GetNamedString(L"time",L"09:00"));
         if(time.size()!=5||time[2]!=':'||!isdigit(time[0])||!isdigit(time[1])||!isdigit(time[3])||!isdigit(time[4])||std::stoi(time.substr(0,2))>23||std::stoi(time.substr(3,2))>59)throw std::runtime_error("invalid schedule");
         reports.push_back({to_string(kind),time,option.GetNamedBoolean(L"enabled",false)});
       }
       if(reportAuth.size()!=64||!std::all_of(reportAuth.begin(),reportAuth.end(),[](unsigned char c){return std::isxdigit(c)!=0;}))reportAuth.clear();
     }
     nextClean=nextJob=nextShot=nextReportCheck=0;
   }catch(...){enabled=urls=false;reports.clear();reportAuth.clear();}
 }
 void visit(const JsonObject& j){
   if(!j.GetNamedBoolean(L"ok",false)||j.GetNamedNumber(L"hwnd",0)!=current.windowId||!same(current))return;
   string url=to_string(j.GetNamedString(L"value"));
   url=url.substr(0,url.find_first_of("?#"));
   if(url.empty()||url.size()>2048||url.find_first_of(" \t\r\n@\\")!=string::npos)return;
   bool inferred=url.find("://")==string::npos;
   if(inferred){
     if(url.find('.')==string::npos&&url.rfind("localhost",0)!=0)return;
     auto address=lower(url.substr(0,url.find_first_of(":/")));
     url=(address=="127.0.0.1"||address=="localhost"?"http://":"https://")+url;
   }
   winrt::Windows::Foundation::Uri parsed(to_hstring(url));
   string scheme=lower(to_string(parsed.SchemeName())),host=lower(to_string(parsed.Host()));
   if((scheme!="http"&&scheme!="https")||host.empty()||lastUrl==url)return;
   while(!host.empty()&&host.back()=='.')host.pop_back();
   for(auto rule:sensitive){
     if(rule.rfind("*.",0)==0)rule.erase(0,2);
     while(!rule.empty()&&rule.front()=='.')rule.erase(0,1);
     if(host==rule||(host.size()>rule.size()&&host.substr(host.size()-rule.size()-1)=="."+rule))return;
   }
   Query q(db,"INSERT INTO lifelog_browser_visits(ts,browser,hwnd,pid,window_title,page_title,url,domain,scheme,source,status,private,probe_ok,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,'ok',0,1,?)");
   auto app=lower(current.app);app=app.substr(0,app.find('.'));if(app=="msedge")app="edge";
   q.bind(1,now());q.bind(2,app);q.bind(3,current.windowId);q.bind(4,current.pid);
   q.bind(5,current.title);q.bind(6,current.title.substr(0,current.title.rfind(" - ")));
   q.bind(7,url);q.bind(8,host);q.bind(9,scheme);q.bind(10,inferred?"native-inferred-scheme":"native");q.bind(11,now());q.step();
   lastUrl=url;
 }
 void browserTick(){
   if(!urls)return;
   auto app=lower(current.app);
   if(app!="msedge.exe"&&app!="chrome.exe"&&app!="firefox.exe"&&app!="brave.exe"&&app!="vivaldi.exe"&&app!="opera.exe"&&app!="chromium.exe")return;
   if(probe.poll()){
     size_t pos;
     while((pos=probe.output.find('\n'))!=string::npos){
       auto line=probe.output.substr(0,pos);probe.output.erase(0,pos+1);
       JsonObject obj{nullptr};
       if(JsonObject::TryParse(to_hstring(line),obj)&&obj.GetNamedString(L"type",L"")==L"probe"){
         probe.stop();visit(obj);return;
       }
     }
   }else if(now()>=nextProbe){
     nextProbe=now()+15000;
     if(probe.launch(root/L"resources/app.asar.unpacked/native/browser-probe/bin/browser-probe.exe",L"",4000))
       probe.send("{\"cmd\":\"probe\",\"id\":1,\"timeoutMs\":2500,\"hwnd\":"+std::to_string(current.windowId)+"}\n");
   }
 }
 bool dueAt(int64_t at){
   auto t=static_cast<std::time_t>(at/1000);
   std::tm local{};
   if(localtime_s(&local,&t))return false;
   local.tm_hour=local.tm_min=local.tm_sec=0;
   local.tm_isdst=-1;
   const auto midnight=std::mktime(&local);
   if(midnight<0)return false;
   Query q(db,"SELECT count(*),coalesce(max(CASE WHEN app=? AND document_name=? THEN ts END),0) FROM lifelog_visual_observations WHERE ts>=?");
   q.bind(1,current.app);q.bind(2,current.title);q.bind(3,midnight*1000LL);
   return q.step()&&q.num()<limit&&at-q.num(1)>=interval*60000LL;
 }
 bool due(){return dueAt(now());}
 void save(){
   auto pos=capture.output.find('\n');
   if(pos==string::npos||pos>20||capture.output.size()<=pos+1||!same(current))return;
   auto hash=capture.output.substr(0,pos);
   Query prev(db,"SELECT image_hash FROM lifelog_visual_observations WHERE app=? AND document_name=? AND ts>? ORDER BY ts DESC LIMIT 1");
   prev.bind(1,current.app);prev.bind(2,current.title);prev.bind(3,now()-86400000);
   if(prev.step()){
     auto diff=strtoull(prev.str().c_str(),nullptr,10)^strtoull(hash.c_str(),nullptr,10);
     int count=0;while(diff){diff&=diff-1;++count;}
     if(count<=4)return;
   }
   Query capacity(db,"SELECT coalesce(sum(length(image)),0) FROM lifelog_capture_cache");
   if(!capacity.step()||capacity.num()+capture.output.size()>104857600)return;
   Query(db,"BEGIN IMMEDIATE").step();
   try{
     if(!due()){Query(db,"ROLLBACK").step();return;}
     auto ts=now();
     Query q(db,"INSERT INTO lifelog_visual_observations(ts,app,window_id,session_id,document_name,mode,status,image_hash) VALUES(?,?,?,?,?,'native','pending',?)");
     q.bind(1,ts);q.bind(2,current.app);q.bind(3,current.windowId);q.bind(4,session);q.bind(5,current.title);q.bind(6,hash);q.step();
     auto id=sqlite3_last_insert_rowid(db);
     Query c(db,"INSERT INTO lifelog_capture_cache VALUES(?,?,?,?)");
     c.bind(1,id);c.bind(2,auth);
     if(sqlite3_bind_blob(c.s,3,capture.output.data()+pos+1,(int)(capture.output.size()-pos-1),SQLITE_TRANSIENT))throw std::runtime_error("image");
     c.bind(4,ts+retain*3600000LL);c.step();
     Query job(db,"INSERT INTO lifelog_analysis_jobs(kind,dedupe_key,payload_json,available_at,created_at,updated_at) VALUES('visual',?,?,?,?,?)");
     job.bind(1,"native:"+std::to_string(id));job.bind(2,std::to_string(id));job.bind(3,ts);job.bind(4,ts);job.bind(5,ts);job.step();
     Query(db,"COMMIT").step();
   }catch(...){sqlite3_exec(db,"ROLLBACK",nullptr,nullptr,nullptr);throw;}
 }
 void shot(){
   if(!enabled||current.app.empty())return;
   auto app=lower(current.app);
   for(auto& word:blocked)if(app.find(word)!=string::npos)return;
   if(capture.poll()){
     if(WaitForSingleObject(capture.process,0)==WAIT_OBJECT_0){
       DWORD code=1;GetExitCodeProcess(capture.process,&code);
       if(!code){save();nextShot=now()+interval*60000LL;}
       capture.stop();
     }
   }else if(now()-stable>=120000&&now()>=nextShot){
     nextShot=now()+30000;
     if(!due())return;
     JsonObject j;
     j.Insert(L"title",JsonValue::CreateStringValue(to_hstring(current.title)));
     j.Insert(L"hwnd",JsonValue::CreateNumberValue((double)current.windowId));
     j.Insert(L"pid",JsonValue::CreateNumberValue((double)current.pid));
     j.Insert(L"idleMs",JsonValue::CreateNumberValue(idleMs));
     if(capture.launch(root/L"lifelog-service.exe",L"--capture",5000)){
       capture.send(to_string(j.Stringify()));CloseHandle(capture.write);capture.write=nullptr;
     }
   }
 }

 void cleanCacheAt(int64_t at){
     Query clear(db,"DELETE FROM lifelog_capture_cache WHERE expires<=? OR auth<>?");
     clear.bind(1,at);clear.bind(2,enabled?auth:"");clear.step();
     Query(db,"UPDATE lifelog_analysis_jobs SET status='expired',checkpoint_json=NULL WHERE dedupe_key LIKE 'native:%' AND status IN ('pending','running') AND CAST(payload_json AS INTEGER) NOT IN (SELECT id FROM lifelog_capture_cache)").step();
     Query(db,"UPDATE lifelog_visual_observations SET status='expired' WHERE mode='native' AND status='pending' AND id NOT IN (SELECT id FROM lifelog_capture_cache)").step();
 }
 void enqueueReportsAt(int64_t at){
   if(reportAuth.empty())return;
   Query(db,"CREATE TABLE IF NOT EXISTS lifelog_auto_report_periods(period_key TEXT PRIMARY KEY,created_at INTEGER NOT NULL)").step();
   for(const auto& option:reports){
     if(!option.enabled)continue;
     const auto seconds=static_cast<std::time_t>(at/1000);std::tm local{};if(localtime_s(&local,&seconds))continue;
     local.tm_hour=std::stoi(option.time.substr(0,2));local.tm_min=std::stoi(option.time.substr(3,2));local.tm_sec=0;local.tm_isdst=-1;
     auto trigger=std::mktime(&local);if(trigger<0)continue;
     if(trigger*1000LL>at){local.tm_mday--;local.tm_isdst=-1;trigger=std::mktime(&local);}
     if(option.kind=="week"){local.tm_mday-=(local.tm_wday+6)%7;local.tm_isdst=-1;trigger=std::mktime(&local);}
     if(option.kind=="month"){local.tm_mday=1;local.tm_isdst=-1;trigger=std::mktime(&local);}
     if(trigger<0)continue;
     char date[16];std::strftime(date,sizeof(date),"%Y-%m-%d",&local);
     const string prefix="report:"+option.kind+":";
     Query last(db,"SELECT max(period_key) FROM lifelog_auto_report_periods WHERE period_key LIKE ?");last.bind(1,prefix+"%");last.step();
     const string previous=last.str();std::tm cursor=local;
     if(!previous.empty()){
       int y=0,m=0,d=0;if(sscanf_s(previous.c_str()+prefix.size(),"%d-%d-%d",&y,&m,&d)!=3)continue;
       cursor.tm_year=y-1900;cursor.tm_mon=m-1;cursor.tm_mday=d;
       if(option.kind=="day")cursor.tm_mday++;else if(option.kind=="week")cursor.tm_mday+=7;else cursor.tm_mon++;
       cursor.tm_isdst=-1;std::mktime(&cursor);
     }
     for(int batch=0;batch<3;batch++){
     cursor.tm_isdst=-1;const auto scheduled=std::mktime(&cursor);if(scheduled<0||scheduled>trigger)break;
     char cursorDate[16];std::strftime(cursorDate,sizeof(cursorDate),"%Y-%m-%d",&cursor);
     const string key=prefix+cursorDate;
     std::tm prior=cursor;prior.tm_mday--;prior.tm_hour=12;prior.tm_min=prior.tm_sec=0;prior.tm_isdst=-1;
     const auto anchor=std::mktime(&prior);if(anchor<0)break;
     const string payload="{\"kind\":\""+option.kind+"\",\"anchor\":"+std::to_string(anchor*1000LL)+",\"auth\":\""+reportAuth+"\"}";
     Query(db,"BEGIN IMMEDIATE").step();
     try{
       Query pending(db,"SELECT count(*),coalesce(max(available_at),0) FROM lifelog_analysis_jobs WHERE kind='report' AND status IN ('pending','running')");pending.step();
       if(pending.num()>=3 && scheduled*1000LL>=reportSkipBefore){Query(db,"ROLLBACK").step();break;}
       Query mark(db,"INSERT OR IGNORE INTO lifelog_auto_report_periods VALUES(?,?)");mark.bind(1,key);mark.bind(2,at);mark.step();
       if(sqlite3_changes(db)&&scheduled*1000LL>=reportSkipBefore){
         Query job(db,"INSERT INTO lifelog_analysis_jobs(kind,dedupe_key,payload_json,available_at,created_at,updated_at) VALUES('report',?,?,?,?,?)");
         job.bind(1,key);job.bind(2,payload);job.bind(3,std::max(at,pending.num(1)+300000));job.bind(4,at);job.bind(5,at);job.step();
       }
       Query(db,"COMMIT").step();
     }catch(...){sqlite3_exec(db,"ROLLBACK",nullptr,nullptr,nullptr);throw;}
     if(option.kind=="day")cursor.tm_mday++;else if(option.kind=="week")cursor.tm_mday+=7;else cursor.tm_mon++;
     }
   }
 }
 void tick(const string& state){
   // Fail closed if settings were replaced while a control request was in flight.
   std::error_code ec;
   auto changed=fs::last_write_time(profile/L"lifelog-native.json",ec);
   if((!ec&&changed!=configTime)||(ec&&(enabled||urls||!reportAuth.empty())))reload();
   LASTINPUTINFO li={sizeof(li)};
   auto idle=GetLastInputInfo(&li)?GetTickCount()-li.dwTime:0;
#ifdef LIFELOG_TESTING
   if(GetEnvironmentVariableW(L"LIFELOG_TEST_IDLE",nullptr,0))idle=300001;
#endif
   bool eligible=(enabled||!reportAuth.empty())&&(state=="idle"||state=="active")&&idle>=300000;
   if(!eligible&&worker.process){worker.stop();nextJob=0;}
   if(now()>=nextClean){
     nextClean=now()+60000;
     cleanCacheAt(now());
   }
   if(worker.poll()&&WaitForSingleObject(worker.process,0)==WAIT_OBJECT_0)worker.stop();
   if(now()>=nextReportCheck){nextReportCheck=now()+60000;enqueueReportsAt(now());}
   if(eligible&&!worker.process&&now()>=nextJob){
     nextJob=now()+5000;
     bool day=false,week=false,month=false;
     if(!reportAuth.empty())for(const auto& r:reports){if(r.kind=="day")day=r.enabled;else if(r.kind=="week")week=r.enabled;else if(r.kind=="month")month=r.enabled;}
     Query q(db,"SELECT 1 FROM lifelog_analysis_jobs j WHERE ((j.kind='visual' AND j.dedupe_key LIKE 'native:%' AND ?=1) OR (j.kind='report' AND ((?=1 AND j.dedupe_key LIKE 'report:day:%') OR (?=1 AND j.dedupe_key LIKE 'report:week:%') OR (?=1 AND j.dedupe_key LIKE 'report:month:%')) AND NOT EXISTS(SELECT 1 FROM lifelog_analysis_jobs v WHERE v.kind='visual' AND v.status IN ('pending','running')) AND coalesce((SELECT max(completed_at) FROM lifelog_analysis_jobs WHERE kind='report' AND status='complete'),0)<=?)) AND ((j.status='pending' AND j.available_at<=?) OR (j.status='running' AND j.lease_until<=?)) LIMIT 1");
     q.bind(1,int64_t(enabled));q.bind(2,int64_t(day));q.bind(3,int64_t(week));q.bind(4,int64_t(month));q.bind(5,now()-300000);q.bind(6,now());q.bind(7,now());
     if(q.step()){
#ifdef LIFELOG_TESTING
       auto workerPath=root/L"resources/app/lifelog/background/worker.js";
#else
       auto workerPath=root/L"resources/app.asar/lifelog/background/worker.js";
#endif
       worker.launch(ui,L"\""+workerPath.wstring()+L"\" \""+dbPath.wstring()+L"\" \""+profile.wstring()+L"\" "+std::to_wstring(now()-idle),240000,true);
     }
   }
   if(!urls&&!enabled)return;
   if(state!="active"||!current.windowId||!same(current)){reset();return;}
   browserTick();shot();
 }
};
Extras::Extras(fs::path d,fs::path p,fs::path u,string s):impl(std::make_unique<Impl>(d,p,u,s)){}
Extras::~Extras()=default;
void Extras::reset(){impl->reset();}
void Extras::reload(){impl->reload();}
void Extras::sample(const WindowObservation& w){
 if(privateTitle(w.title)||w.state!="active"){reset();return;}
 if(w.windowId!=impl->current.windowId||w.pid!=impl->current.pid||w.title!=impl->current.title){
   reset();impl->stable=now();impl->nextProbe=now()+600;impl->nextShot=0;
 }
 impl->current=w;
}
bool Extras::browser()const{return impl->urls;}
bool Extras::analyzing()const{return impl->worker.process!=nullptr;}
void Extras::tick(const string& state){impl->tick(state);}
}
