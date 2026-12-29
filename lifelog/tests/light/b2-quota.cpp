#include "../../../native/lifelog-service/src/extras.cpp"
#include <cassert>
#include <cstdio>
int wmain(int argc,wchar_t** argv){
 assert(argc==2);
 std::filesystem::path profile=argv[1];
 lifelog::Extras::Impl service(profile/L"inventory.db",profile,profile/L"app/Family Inventory.exe","test");
 assert(service.enabled && service.limit==1);
 service.current.app="quota-fixture";
 service.current.title="unrelated";
 assert(!service.due());
 service.limit=2;
 assert(!service.due());
 service.limit=3;
 assert(service.due());
 service.current.app="powershell.exe";
 service.current.title="LifeLog B2 Inventory filtering - inventory.js - Visual Studio Code fixture";
 service.interval=1440;
 assert(!service.due());
 puts("PASS daily cap and same-title interval on actual B2 observations");
}
