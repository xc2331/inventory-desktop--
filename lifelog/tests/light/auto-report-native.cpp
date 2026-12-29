#include "../../../native/lifelog-service/src/extras.cpp"
#include <cassert>
#include <cstdio>
int wmain(int argc,wchar_t** argv){
 assert(argc==2);std::filesystem::path profile=argv[1];
 lifelog::Extras::Impl s(profile/L"inventory.db",profile,profile/L"app/Family Inventory.exe","test");
 lifelog::Query(s.db,"CREATE TABLE IF NOT EXISTS lifelog_analysis_jobs(id INTEGER PRIMARY KEY,kind TEXT,dedupe_key TEXT,payload_json TEXT,status TEXT DEFAULT 'pending',available_at INTEGER,created_at INTEGER,updated_at INTEGER)").step();
 lifelog::Query(s.db,"DELETE FROM lifelog_analysis_jobs").step();lifelog::Query(s.db,"DROP TABLE IF EXISTS lifelog_auto_report_periods").step();
 s.reportAuth=std::string(64,'a');s.reports={{"day","09:00",true},{"week","09:00",true},{"month","09:00",true}};
 std::tm date={};date.tm_year=126;date.tm_mon=11;date.tm_mday=21;date.tm_hour=10;date.tm_isdst=-1;
 auto at=std::mktime(&date)*1000LL;s.enqueueReportsAt(at);s.enqueueReportsAt(at+1000);
 {lifelog::Query q(s.db,"SELECT count(*) FROM lifelog_analysis_jobs");assert(q.step()&&q.num()==3);}
 lifelog::Query(s.db,"UPDATE lifelog_analysis_jobs SET status='complete'").step();
 std::tm newYear={};newYear.tm_year=127;newYear.tm_mon=0;newYear.tm_mday=1;newYear.tm_hour=10;newYear.tm_isdst=-1;
 const auto later=std::mktime(&newYear)*1000LL;
 s.enqueueReportsAt(later);
 {lifelog::Query q(s.db,"SELECT count(*) FROM lifelog_analysis_jobs WHERE status='pending'");assert(q.step()&&q.num()==3);}
 {lifelog::Query q(s.db,"SELECT max(available_at)-min(available_at) FROM lifelog_analysis_jobs WHERE status='pending'");assert(q.step()&&q.num()>=600000);}
 for(int i=0;i<8;i++){lifelog::Query(s.db,"UPDATE lifelog_analysis_jobs SET status='complete'").step();s.enqueueReportsAt(later);}
 {lifelog::Query q(s.db,"SELECT count(*) FROM lifelog_analysis_jobs WHERE dedupe_key IN ('report:day:2027-01-01','report:week:2026-12-28','report:month:2027-01-01')");assert(q.step()&&q.num()==3);}
 lifelog::Query(s.db,"UPDATE lifelog_analysis_jobs SET status='complete'").step();s.reportSkipBefore=later+86400000LL*10;s.enqueueReportsAt(later+86400000LL*3);
 {lifelog::Query q(s.db,"SELECT count(*) FROM lifelog_analysis_jobs WHERE status='pending'");assert(q.step()&&q.num()==0);}
 try{s.tick("active");}catch(...){}
 assert(s.reportAuth.empty());
 puts("PASS bounded catch-up, five-minute spacing, skip watermark and cross-period scheduling");
}
