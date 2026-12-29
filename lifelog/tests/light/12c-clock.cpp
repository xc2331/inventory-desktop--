#include "../../../native/lifelog-service/src/extras.cpp"
#include <cassert>
#include <cstdio>
int wmain(int argc,wchar_t** argv){
 assert(argc==2);
 std::filesystem::path profile=argv[1];
 lifelog::Extras::Impl s(profile/L"inventory.db",profile,profile/L"app/Family Inventory.exe","test");
 s.limit=30;s.interval=30;s.current.app="fixture";s.current.title="fixture";
 auto* db=s.db;
 lifelog::Query(db,"DROP TABLE IF EXISTS lifelog_visual_observations").step();
 lifelog::Query(db,"CREATE TABLE lifelog_visual_observations(id INTEGER PRIMARY KEY,ts INTEGER,app TEXT,document_name TEXT,mode TEXT,status TEXT)").step();
 lifelog::Query(db,"CREATE TABLE IF NOT EXISTS lifelog_analysis_jobs(dedupe_key TEXT,status TEXT,checkpoint_json TEXT,payload_json TEXT)").step();
 const auto t=std::time(nullptr);
 std::tm local{};localtime_s(&local,&t);local.tm_hour=12;local.tm_min=0;local.tm_sec=0;local.tm_isdst=-1;
 auto day=std::mktime(&local)*1000LL;
 for(int i=0;i<30;i++){lifelog::Query q(db,"INSERT INTO lifelog_visual_observations(ts,app,document_name) VALUES(?,?,?)");q.bind(1,day+i);q.bind(2,"other");q.bind(3,"other");q.step();}
 assert(!s.dueAt(day+60000));
 local.tm_mday+=1;local.tm_isdst=-1;
 auto next=std::mktime(&local)*1000LL;
 assert(s.dueAt(next));
 s.enabled=true;s.auth="test-consent";
 lifelog::Query(db,"DELETE FROM lifelog_capture_cache").step();
 {lifelog::Query q(db,"INSERT INTO lifelog_capture_cache VALUES(1,?,x'01',?)");q.bind(1,s.auth);q.bind(2,day+86400000LL);q.step();}
 s.cleanCacheAt(day+86400000LL-1);
 {lifelog::Query q(db,"SELECT count(*) FROM lifelog_capture_cache");assert(q.step()&&q.num()==1);}
 s.cleanCacheAt(day+86400000LL);
 {lifelog::Query q(db,"SELECT count(*) FROM lifelog_capture_cache");assert(q.step()&&q.num()==0);}
 {lifelog::Query q(db,"INSERT INTO lifelog_capture_cache VALUES(2,?,x'01',?)");q.bind(1,s.auth);q.bind(2,day+99999999LL);q.step();}
 s.enabled=false;s.cleanCacheAt(day+1);
 {lifelog::Query q(db,"SELECT count(*) FROM lifelog_capture_cache");assert(q.step()&&q.num()==0);}
 puts("PASS daily cap, local-day reset, 24-hour expiry and authorization revocation");
}
