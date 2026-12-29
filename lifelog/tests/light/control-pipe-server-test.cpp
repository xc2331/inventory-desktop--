#include "../../../native/lifelog-service/src/control_pipe.h"
#include <windows.h>
#include <cstdio>
#include <string>
int wmain(int argc, wchar_t** argv) {
  if (argc != 2 && argc != 3) return 2;
  HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr); if (!done) return 2;
  lifelog::ControlPipe pipe;
  if (!pipe.start(argv[1], [done](const std::string& command) {
    std::fprintf(stderr, "handled=%s\n", command.c_str()); std::fflush(stderr);
    if (command == "shutdown") SetEvent(done);
    return std::string("{\"version\":1,\"ok\":true,\"command\":\"") + command + "\"}";
  })) { CloseHandle(done); return 3; }
  std::puts("ready"); std::fflush(stdout);
  const DWORD timeout=argc==3 ? wcstoul(argv[2],nullptr,10) : 15000;
  DWORD result = WaitForSingleObject(done, timeout);
  if (result == WAIT_OBJECT_0) Sleep(100); // allow the test response to finish
  pipe.stop(); CloseHandle(done);
  return result == WAIT_OBJECT_0 || (argc==3 && result==WAIT_TIMEOUT) ? 0 : 4;
}
