#include "file_path_rules.h"
#include <algorithm>
#include <cwctype>
#include <set>
#include <vector>

namespace lifelog {
namespace {
std::wstring lower(std::wstring s){for(auto& c:s)c=static_cast<wchar_t>(std::towlower(c));return s;}
bool ends(const std::wstring& s,const std::wstring& suffix){return s.size()>=suffix.size()&&s.compare(s.size()-suffix.size(),suffix.size(),suffix)==0;}
bool ignoredDirectory(const std::wstring& s){
  static const std::set<std::wstring> names={L".git",L".hg",L".svn",L"node_modules",L"bower_components",L"dist",L"build",L"out",L"output",L"coverage",L"release",L".next",L".nuxt",L".svelte-kit",L".parcel-cache",L".turbo",L".vite",L".cache",L"__pycache__",L".pytest_cache",L".mypy_cache",L".ruff_cache",L".venv",L"venv",L"target",L"obj",L".gradle",L".idea",L".vs"};
  if(names.count(s))return true;
  if(s.rfind(L"release-",0)==0 && s.size()>8){for(std::size_t i=8;i<s.size();++i){wchar_t c=s[i];if(!((c>=L'a'&&c<=L'z')||(c>=L'0'&&c<=L'9')||c==L'_'||c==L'.'||c==L'-'))return false;}return true;}
  return false;
}
bool ignoredFile(const std::wstring& s){
  if(s.rfind(L"~$",0)==0 || s==L".ds_store" || s==L"thumbs.db" || s==L"desktop.ini" || s==L".eslintcache" || ends(s,L"~"))return true;
  static const std::vector<std::wstring> suffixes={L".tmp",L".temp",L".swp",L".swo",L".swx",L".log",L".pid",L".lck",L".crdownload",L".part",L".partial",L".pyc",L".pyo",L".class",L".tsbuildinfo",L".eslintcache",L".orig",L".rej"};
  for(const auto& suffix:suffixes)if(ends(s,suffix))return true;
  auto p=s.rfind(L".log.");if(p!=std::wstring::npos && p+5<s.size()){for(std::size_t i=p+5;i<s.size();++i)if(s[i]<L'0'||s[i]>L'9')return false;return true;}
  return false;
}
}
bool isIgnoredRelativePath(const std::wstring& relativePath){
  if(relativePath.empty() || relativePath[0]==L'\\' || relativePath[0]==L'/' || relativePath.find(L'\0')!=std::wstring::npos || (relativePath.size()>1 && relativePath[1]==L':'))return true;
  std::vector<std::wstring> parts;std::size_t start=0;
  for(std::size_t i=0;i<=relativePath.size();++i){if(i==relativePath.size()||relativePath[i]==L'\\'||relativePath[i]==L'/'){
    auto p=relativePath.substr(start,i-start);if(p.empty()||p==L"."||p==L"..")return true;parts.push_back(lower(std::move(p)));start=i+1;
  }}
  if(parts.empty() || parts.size()>9)return true;
  for(const auto& p:parts)if(ignoredDirectory(p))return true;
  return ignoredFile(parts.back());
}
}  // namespace lifelog
