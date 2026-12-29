#define WIN32_LEAN_AND_MEAN
#include "control_pipe.h"
#include <sddl.h>
#include <array>
#include <vector>
#include <utility>

namespace lifelog {
namespace {
constexpr std::size_t kMax = 16 * 1024;
constexpr DWORD kIoTimeoutMs = 2000;
bool validName(const std::wstring& name) {
  const std::wstring prefix = L"\\\\.\\pipe\\lifelog-";
  if (name.size() != prefix.size() + 32 || name.compare(0, prefix.size(), prefix) != 0) return false;
  for (std::size_t i = prefix.size(); i < name.size(); ++i) {
    wchar_t c = name[i]; if (!((c >= L'0' && c <= L'9') || (c >= L'a' && c <= L'f'))) return false;
  }
  return true;
}
PSECURITY_DESCRIPTOR userOnlyDescriptor() {
  HANDLE token = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return nullptr;
  DWORD bytes = 0; GetTokenInformation(token, TokenUser, nullptr, 0, &bytes);
  std::vector<unsigned char> data(bytes);
  if (!bytes || !GetTokenInformation(token, TokenUser, data.data(), bytes, &bytes)) { CloseHandle(token); return nullptr; }
  CloseHandle(token);
  LPWSTR sid = nullptr;
  if (!ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid, &sid)) return nullptr;
  std::wstring sddl = L"D:P(A;;GA;;;SY)(A;;GA;;;"; sddl += sid; sddl += L")"; LocalFree(sid);
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1, &descriptor, nullptr)) return nullptr;
  return descriptor;
}
bool waitIo(HANDLE pipe, HANDLE stop, OVERLAPPED& ov, DWORD timeout, DWORD& bytes) {
  HANDLE waits[] = {stop, ov.hEvent};
  const DWORD result = WaitForMultipleObjects(2, waits, FALSE, timeout);
  if (result != WAIT_OBJECT_0 + 1) {
    CancelIoEx(pipe, &ov);
    WaitForSingleObject(ov.hEvent, INFINITE);
    return false;
  }
  return GetOverlappedResult(pipe, &ov, &bytes, FALSE) != FALSE;
}
bool connectClient(HANDLE pipe, HANDLE stop) {
  OVERLAPPED ov = {}; ov.hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  if (!ov.hEvent) return false;
  bool ok = ConnectNamedPipe(pipe, &ov) != FALSE;
  if (!ok) {
    DWORD error = GetLastError(), ignored = 0;
    ok = error == ERROR_PIPE_CONNECTED || (error == ERROR_IO_PENDING && waitIo(pipe, stop, ov, INFINITE, ignored));
  }
  CloseHandle(ov.hEvent); return ok;
}
bool transfer(HANDLE pipe, HANDLE stop, bool write, void* buffer, DWORD length, DWORD& transferred) {
  OVERLAPPED ov = {}; ov.hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  if (!ov.hEvent) return false;
  transferred = 0;
  bool ok = write ? WriteFile(pipe, buffer, length, &transferred, &ov) != FALSE : ReadFile(pipe, buffer, length, &transferred, &ov) != FALSE;
  if (!ok && GetLastError() == ERROR_IO_PENDING) ok = waitIo(pipe, stop, ov, kIoTimeoutMs, transferred);
  CloseHandle(ov.hEvent); return ok;
}
std::string commandOf(const std::string& line) {
  static const std::array<const char*, 7> commands = {"status", "pause", "resume", "reload-config", "show", "shutdown", "detach"};
  for (const auto* command : commands) {
    if (line == std::string("{\"version\":1,\"command\":\"") + command + "\"}") return command;
  }
  return {};
}
}
ControlPipe::~ControlPipe() { stop(); }
bool ControlPipe::start(const std::wstring& name, Handler handler) {
  if (pipe_ != INVALID_HANDLE_VALUE || !validName(name) || !handler) return false;
  auto descriptor = userOnlyDescriptor(); if (!descriptor) return false;
  SECURITY_ATTRIBUTES security = {sizeof(security), descriptor, FALSE};
  pipe_ = CreateNamedPipeW(name.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, static_cast<DWORD>(kMax), static_cast<DWORD>(kMax), 0, &security);
  LocalFree(descriptor);
  if (pipe_ == INVALID_HANDLE_VALUE) return false;
  stopEvent_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  if (!stopEvent_) { CloseHandle(pipe_); pipe_ = INVALID_HANDLE_VALUE; return false; }
  handler_ = std::move(handler);
  try { thread_ = std::thread(&ControlPipe::run, this); }
  catch (...) { CloseHandle(stopEvent_); CloseHandle(pipe_); stopEvent_ = nullptr; pipe_ = INVALID_HANDLE_VALUE; return false; }
  return true;
}
void ControlPipe::stop() {
  if (!stopEvent_) return;
  SetEvent(stopEvent_);
  if (thread_.joinable()) thread_.join();
  CloseHandle(pipe_); CloseHandle(stopEvent_); pipe_ = INVALID_HANDLE_VALUE; stopEvent_ = nullptr;
}
void ControlPipe::run() {
  while (WaitForSingleObject(stopEvent_, 0) != WAIT_OBJECT_0) {
    if (!connectClient(pipe_, stopEvent_)) break;
    std::string line; char chunk[1024]; DWORD bytes = 0;
    while (line.size() <= kMax && line.find('\n') == std::string::npos && transfer(pipe_, stopEvent_, false, chunk, sizeof(chunk), bytes) && bytes) line.append(chunk, bytes);
    const auto pos = line.find('\n');
    if (pos != std::string::npos && pos <= kMax) {
      const auto command = commandOf(line.substr(0, pos));
      std::string response = "{\"version\":1,\"ok\":false}";
      if (!command.empty()) { try { response = handler_(command); } catch (...) {} }
      if (response.size() <= kMax - 1) {
        response += '\n'; std::size_t offset = 0;
        while (offset < response.size()) {
          DWORD written = 0;
          if (!transfer(pipe_, stopEvent_, true, response.data() + offset, static_cast<DWORD>(response.size() - offset), written) || !written) break;
          offset += written;
        }
        // DisconnectNamedPipe discards unread data. Let the one-request client
        // consume the response and close, with a bounded, cancellable wait.
        if (offset == response.size()) { char ignored = 0; DWORD read = 0; transfer(pipe_, stopEvent_, false, &ignored, 1, read); }
      }
    }
    DisconnectNamedPipe(pipe_);
  }
}
}  // namespace lifelog
