#pragma once
#include <string>
namespace lifelog {
// Input must be a path relative to an explicitly authorized watch root.
bool isIgnoredRelativePath(const std::wstring& relativePath);
}
