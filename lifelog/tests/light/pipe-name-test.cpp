#include "../../../native/lifelog-service/src/pipe_name.h"
#include <windows.h>
#include <cstdio>
int wmain(int argc, wchar_t** argv) {
  if (argc != 2) return 2;
  auto name = lifelog::pipeNameForDataDir(argv[1]);
  if (name.empty()) return 3;
  std::wprintf(L"%ls\n", name.c_str()); return 0;
}
