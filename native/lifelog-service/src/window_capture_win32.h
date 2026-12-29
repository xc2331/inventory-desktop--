#pragma once
#include <cstdint>
#include <functional>
#include <string>
#include <vector>
#include <windows.h>

namespace lifelog {
enum class CaptureStatus { Ok, NotAuthorized, NotForeground, Unavailable, TooLarge, Empty, EncodingError };
struct CaptureResult { CaptureStatus status=CaptureStatus::Unavailable; std::vector<std::uint8_t> jpeg; unsigned width=0,height=0; std::uint64_t hash=0; };
// Captures only the specified foreground window. No desktop fallback and no
// disk writes. PrintWindow can block in another app: invoke this function in a
// short-lived helper process with a host-enforced timeout, never the main loop.
// authorized must check current consent, blacklist, lock/idle/pause and the
// selected provider; expectedTitle binds the request to the observed content.
CaptureResult captureForegroundJpeg(HWND window,DWORD pid,const std::wstring& expectedTitle,const std::function<bool()>& authorized);
}  // namespace lifelog
