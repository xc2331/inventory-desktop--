#define NOMINMAX
#include "file_ingest.h"
#include "file_path_rules.h"
#include <algorithm>
#include <cwctype>
#include <filesystem>
#include <stdexcept>
#include <utility>

namespace lifelog {
namespace {
std::atomic<std::uint64_t> globalSequence{0};
std::string utf8(const std::wstring& value){if(value.empty())return {};int n=WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,value.data(),static_cast<int>(value.size()),nullptr,0,nullptr,nullptr);if(!n)return {};std::string out(static_cast<std::size_t>(n),'\0');if(!WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,value.data(),static_cast<int>(value.size()),out.data(),n,nullptr,nullptr))return {};return out;}
}
FileIngest::FileIngest(std::string sessionId,std::size_t maxPending):sessionId_(std::move(sessionId)),buffer_(maxPending){if(sessionId_.empty())throw std::invalid_argument("session id required");}
FileIngest::~FileIngest(){stop();}
bool FileIngest::start(const std::wstring& root){
  if(watcher_.running() || root.empty() || !std::filesystem::path(root).is_absolute())return false;
  root_=std::filesystem::path(root).lexically_normal().wstring();
  return watcher_.start(root_,[this](const FileChange& e){onChange(e);});
}
void FileIngest::stop(){watcher_.stop();}
void FileIngest::onChange(const FileChange& e){
  if(e.action==FileAction::Overflow||e.action==FileAction::Error){++overflows_;return;}
  if(isIgnoredRelativePath(e.relativePath))return;
  try {
    const auto relative=std::filesystem::path(e.relativePath);
    if(relative.is_absolute() || relative.has_root_name() || relative.has_root_directory()){++overflows_;return;}
    const auto full=(std::filesystem::path(root_)/relative).lexically_normal();
    FileActivity f;f.eventId=sessionId_+":file:"+std::to_string(++globalSequence);f.sessionId=sessionId_;
    f.action=e.action==FileAction::Created||e.action==FileAction::RenameTo?"create":e.action==FileAction::Deleted||e.action==FileAction::RenameFrom?"delete":"change";
    f.reason=e.action==FileAction::RenameFrom?"native-rename-from":e.action==FileAction::RenameTo?"native-rename-to":"native-observed";
    f.filePath=utf8(full.wstring());f.relativePath=utf8(relative.wstring());f.fileName=utf8(relative.filename().wstring());
    auto ext=relative.extension().wstring();std::transform(ext.begin(),ext.end(),ext.begin(),[](wchar_t c){return static_cast<wchar_t>(std::towlower(c));});f.ext=utf8(ext);
    f.ts=e.observedAt;f.updatedAt=e.observedAt;
    if(f.filePath.empty()||f.relativePath.empty()||!buffer_.push(f))++overflows_;
  } catch (...) {++overflows_;}
}
bool FileIngest::flush(CollectorStore& store){
  auto batch=buffer_.beginBatch();if(batch.empty())return true;
  try{store.writeFiles(batch);buffer_.commitBatch();return true;}catch(...){buffer_.rollbackBatch();return false;}
}
}  // namespace lifelog
