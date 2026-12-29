#define WIN32_LEAN_AND_MEAN
#include "pipe_name.h"
#include <windows.h>
#include <bcrypt.h>
#include <vector>

namespace lifelog {
std::wstring pipeNameForDataDir(const std::wstring& input) {
  const bool drive = input.size() >= 3 && ((input[0] >= L'a' && input[0] <= L'z') || (input[0] >= L'A' && input[0] <= L'Z')) && input[1] == L':' && (input[2] == L'\\' || input[2] == L'/');
  const auto uncSeparator = input.find_first_of(L"\\/", 2);
  const bool unc = input.size() >= 5 && input[0] == L'\\' && input[1] == L'\\' && uncSeparator != std::wstring::npos && uncSeparator > 2 && uncSeparator + 1 < input.size() && input[uncSeparator + 1] != L'\\' && input[uncSeparator + 1] != L'/';
  if ((!drive && !unc) || input.size() > 32760 || input.find(L'\0') != std::wstring::npos) return {};
  DWORD length = GetFullPathNameW(input.c_str(), 0, nullptr, nullptr);
  if (!length || length > 32768) return {};
  std::vector<wchar_t> buffer(length);
  DWORD written = GetFullPathNameW(input.c_str(), length, buffer.data(), nullptr);
  if (!written || written >= length) return {};
  std::wstring normalized(buffer.data(), written);
  while (!normalized.empty() && normalized.back() == L'\\') normalized.pop_back();
  if (normalized.empty()) return {};
  int lowerSize = LCMapStringEx(LOCALE_NAME_INVARIANT, LCMAP_LOWERCASE, normalized.data(), static_cast<int>(normalized.size()), nullptr, 0, nullptr, nullptr, 0);
  if (!lowerSize) return {};
  std::wstring lower(static_cast<std::size_t>(lowerSize), L'\0');
  if (!LCMapStringEx(LOCALE_NAME_INVARIANT, LCMAP_LOWERCASE, normalized.data(), static_cast<int>(normalized.size()), lower.data(), lowerSize, nullptr, nullptr, 0)) return {};
  int bytes = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, lower.data(), lowerSize, nullptr, 0, nullptr, nullptr);
  if (!bytes) return {};
  std::vector<unsigned char> utf8(static_cast<std::size_t>(bytes));
  if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, lower.data(), lowerSize, reinterpret_cast<char*>(utf8.data()), bytes, nullptr, nullptr)) return {};
  BCRYPT_ALG_HANDLE alg = nullptr; BCRYPT_HASH_HANDLE hash = nullptr; DWORD size = 0, result = 0;
  if (BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, nullptr, 0) < 0) return {};
  if (BCryptGetProperty(alg, BCRYPT_OBJECT_LENGTH, reinterpret_cast<PUCHAR>(&size), sizeof(size), &result, 0) < 0) { BCryptCloseAlgorithmProvider(alg, 0); return {}; }
  std::vector<unsigned char> object(size), digest(32);
  NTSTATUS status = BCryptCreateHash(alg, &hash, object.data(), size, nullptr, 0, 0);
  if (status >= 0) status = BCryptHashData(hash, utf8.data(), static_cast<ULONG>(utf8.size()), 0);
  if (status >= 0) status = BCryptFinishHash(hash, digest.data(), static_cast<ULONG>(digest.size()), 0);
  if (hash) BCryptDestroyHash(hash); BCryptCloseAlgorithmProvider(alg, 0);
  if (status < 0) return {};
  static const wchar_t hex[] = L"0123456789abcdef";
  std::wstring name = L"\\\\.\\pipe\\lifelog-";
  for (std::size_t i = 0; i < 16; ++i) { name.push_back(hex[digest[i] >> 4]); name.push_back(hex[digest[i] & 15]); }
  return name;
}
}  // namespace lifelog
