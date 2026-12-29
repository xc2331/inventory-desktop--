#pragma once
#include <string>
#include <windows.h>

namespace lifelog {
enum class OwnershipResult { Acquired, AlreadyRunning, Error };
// Acquire/release on the same thread. The lock is per normalized data
// directory and per Windows logon session, and restricted to the current user.
class CollectorOwnership {
 public:
  CollectorOwnership() = default;
  ~CollectorOwnership();
  CollectorOwnership(const CollectorOwnership&) = delete;
  CollectorOwnership& operator=(const CollectorOwnership&) = delete;
  OwnershipResult acquire(const std::wstring& dataDir);
  void release();
 private:
  HANDLE mutex_ = nullptr;
  DWORD ownerThread_ = 0;
};
}  // namespace lifelog
