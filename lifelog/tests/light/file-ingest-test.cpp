#include "../../../native/lifelog-service/src/file_ingest.h"
#include <windows.h>
#include <cstdio>
#include <exception>
std::int64_t nowMs(){FILETIME f;GetSystemTimePreciseAsFileTime(&f);ULARGE_INTEGER u;u.LowPart=f.dwLowDateTime;u.HighPart=f.dwHighDateTime;return static_cast<std::int64_t>(u.QuadPart/10000ULL-11644473600000ULL);}
int wmain(int argc,wchar_t** argv){
  if(argc!=3)return 2;
  try{
    lifelog::CollectorStore store(argv[2]);store.startSession("file-fixture",nowMs());
    lifelog::FileIngest watcher("file-fixture");if(!watcher.start(argv[1]))return 3;
    std::puts("ready");std::fflush(stdout);char line[16];std::fgets(line,sizeof(line),stdin);
    watcher.stop();while(watcher.pending())if(!watcher.flush(store))return 4;
    if(watcher.overflows())return 5;store.closeSession("file-fixture",nowMs());return 0;
  }catch(const std::exception& e){std::fprintf(stderr,"file ingest failed: %s\n",e.what());return 1;}
}
