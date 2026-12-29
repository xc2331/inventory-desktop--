#include "../../../native/lifelog-service/src/file_path_rules.h"
#include <cassert>
#include <cstdio>
using lifelog::isIgnoredRelativePath;
int main(){
  assert(!isIgnoredRelativePath(L"src\\main.ts"));assert(!isIgnoredRelativePath(L"notes.logbook"));
  assert(isIgnoredRelativePath(L".git\\config"));assert(isIgnoredRelativePath(L"src\\NODE_MODULES\\x.js"));
  assert(isIgnoredRelativePath(L"release-v206\\app.exe"));assert(isIgnoredRelativePath(L"~$draft.docx"));
  assert(isIgnoredRelativePath(L"notes.log.3"));assert(isIgnoredRelativePath(L"../private.txt"));
  assert(isIgnoredRelativePath(L"C:\\outside.txt"));assert(isIgnoredRelativePath(L"\\outside.txt"));
  assert(isIgnoredRelativePath(L"a\\b\\c\\d\\e\\f\\g\\h\\i\\j.txt"));
  std::puts("PASS native watched-root path filtering and traversal protection");
}
