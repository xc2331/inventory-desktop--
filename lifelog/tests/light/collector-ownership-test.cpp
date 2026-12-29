#include "../../../native/lifelog-service/src/collector_ownership.h"
#include <cstdio>
#include <cwchar>
int wmain(int argc,wchar_t** argv){
  if(argc!=3)return 2;lifelog::CollectorOwnership ownership;auto result=ownership.acquire(argv[2]);
  if(result==lifelog::OwnershipResult::AlreadyRunning){std::puts("busy");return 10;}
  if(result!=lifelog::OwnershipResult::Acquired)return 3;
  std::puts("acquired");std::fflush(stdout);
  if(std::wcscmp(argv[1],L"hold")==0){char s[8];std::fgets(s,sizeof(s),stdin);}
  if(std::wcscmp(argv[1],L"delay")==0)Sleep(5000);
  return 0;
}
