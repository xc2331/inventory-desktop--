#pragma once
#include <atomic>
#include <functional>
#include <string>
#include <thread>
#include <windows.h>

namespace lifelog {
// Local, current-user-only control endpoint. The handler runs on the pipe
// thread and must synchronize access to host state. It must not call stop().
class ControlPipe {
 public:
  using Handler = std::function<std::string(const std::string&)>;
  ControlPipe() = default;
  ~ControlPipe();
  ControlPipe(const ControlPipe&) = delete;
  ControlPipe& operator=(const ControlPipe&) = delete;
  bool start(const std::wstring& pipeName, Handler handler);
  void stop();
 private:
  void run();
  HANDLE pipe_ = INVALID_HANDLE_VALUE;
  HANDLE stopEvent_ = nullptr;
  std::thread thread_;
  Handler handler_;
};
}  // namespace lifelog
