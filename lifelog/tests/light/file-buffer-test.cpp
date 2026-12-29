#include "../../../native/lifelog-service/src/file_buffer.h"
#include <cassert>
#include <cstdio>
using namespace lifelog;
FileActivity event(const char* id,const char* action,const char* path,long long ts){FileActivity f;f.eventId=id;f.sessionId="fixture";f.action=action;f.filePath=path;f.relativePath=path;f.ts=ts;f.updatedAt=ts;return f;}
int main(){
  FileBuffer q(3,500);assert(q.push(event("1","change","a",1000)));assert(q.push(event("2","change","a",1300)));
  assert(q.pending()==1);assert(q.push(event("3","create","b",1400)));auto batch=q.beginBatch(2);assert(batch.size()==2);assert(batch[0].eventCount==2 && batch[0].updatedAt==1300);
  assert(q.push(event("4","delete","c",1500)));assert(!q.push(event("5","create","d",1600))); // in-flight items count against capacity
  assert(q.rollbackBatch());assert(q.pending()==3);batch=q.beginBatch(3);assert(batch.size()==3 && batch[0].eventId=="1" && batch[2].eventId=="4");
  assert(q.commitBatch());assert(q.pending()==0);assert(!q.commitBatch());
  std::puts("PASS bounded file debounce, in-flight capacity and atomic retry order");
}
