#include "../../../native/lifelog-service/src/file_watcher_win32.h"
#include <cstdio>
#include <string>
#include <windows.h>
using namespace lifelog;
std::string utf8(const std::wstring& s){if(s.empty())return {};int n=WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,s.data(),static_cast<int>(s.size()),nullptr,0,nullptr,nullptr);if(!n)return {};std::string out(static_cast<std::size_t>(n),'\0');WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,s.data(),static_cast<int>(s.size()),out.data(),n,nullptr,nullptr);return out;}
int wmain(int argc,wchar_t** argv){
  if(argc!=2)return 2;FileWatcherWin32 watcher;
  if(!watcher.start(argv[1],[](const FileChange& e){auto p=utf8(e.relativePath);std::printf("%s|%s\n",fileActionName(e.action),p.c_str());std::fflush(stdout);})){std::fputs("watcher start failed\n",stderr);return 3;}
  std::puts("ready");std::fflush(stdout);char line[16];std::fgets(line,sizeof(line),stdin);watcher.stop();return 0;
}
