#pragma once
#include <string>
namespace lifelog {
// Returns empty on invalid or non-absolute input. Names are local and stable.
std::wstring pipeNameForDataDir(const std::wstring& dataDir);
}
