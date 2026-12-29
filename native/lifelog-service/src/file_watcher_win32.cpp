#define WIN32_LEAN_AND_MEAN
#include "file_watcher_win32.h"
#include "file_path_rules.h"
#include <cstddef>
#include <utility>
#include <vector>

namespace lifelog {
namespace {
std::int64_t nowMs(){FILETIME f;GetSystemTimePreciseAsFileTime(&f);ULARGE_INTEGER t;t.LowPart=f.dwLowDateTime;t.HighPart=f.dwHighDateTime;return static_cast<std::int64_t>(t.QuadPart/10000ULL-11644473600000ULL);}
FileAction actionOf(DWORD action){switch(action){case FILE_ACTION_ADDED:return FileAction::Created;case FILE_ACTION_REMOVED:return FileAction::Deleted;case FILE_ACTION_MODIFIED:return FileAction::Modified;case FILE_ACTION_RENAMED_OLD_NAME:return FileAction::RenameFrom;case FILE_ACTION_RENAMED_NEW_NAME:return FileAction::RenameTo;default:return FileAction::Error;}}
}
FileWatcherWin32::~FileWatcherWin32(){stop();}
bool FileWatcherWin32::start(const std::wstring& root,Callback callback){
  if(running_ || root.empty() || !callback || directory_!=INVALID_HANDLE_VALUE)return false;
  directory_=CreateFileW(root.c_str(),FILE_LIST_DIRECTORY,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS|FILE_FLAG_OVERLAPPED,nullptr);
  if(directory_==INVALID_HANDLE_VALUE)return false;
  stopEvent_=CreateEventW(nullptr,TRUE,FALSE,nullptr);
  if(!stopEvent_){CloseHandle(directory_);directory_=INVALID_HANDLE_VALUE;return false;}
  readyEvent_=CreateEventW(nullptr,TRUE,FALSE,nullptr);
  if(!readyEvent_){CloseHandle(stopEvent_);CloseHandle(directory_);stopEvent_=nullptr;directory_=INVALID_HANDLE_VALUE;return false;}
  callback_=std::move(callback);running_=true;
  try{thread_=std::thread(&FileWatcherWin32::run,this);}catch(...){running_=false;CloseHandle(readyEvent_);CloseHandle(stopEvent_);CloseHandle(directory_);readyEvent_=nullptr;stopEvent_=nullptr;directory_=INVALID_HANDLE_VALUE;return false;}
  if(WaitForSingleObject(readyEvent_,5000)!=WAIT_OBJECT_0 || !running_){stop();return false;}
  return true;
}
void FileWatcherWin32::stop(){
  if(!stopEvent_)return;SetEvent(stopEvent_);CancelIoEx(directory_,nullptr);
  if(thread_.joinable())thread_.join();
  CloseHandle(directory_);CloseHandle(stopEvent_);CloseHandle(readyEvent_);directory_=INVALID_HANDLE_VALUE;stopEvent_=nullptr;readyEvent_=nullptr;running_=false;
}
void FileWatcherWin32::emit(FileAction action,const std::wstring& path,DWORD error){
  if(callback_){try{callback_(FileChange{action,path,nowMs(),error});}catch(...){}}
}
void FileWatcherWin32::run(){
  std::vector<unsigned char> buffer(64*1024);
  HANDLE event=CreateEventW(nullptr,TRUE,FALSE,nullptr);
  if(!event){emit(FileAction::Error,{},GetLastError());running_=false;SetEvent(readyEvent_);return;}
  bool ready=false;
  while(WaitForSingleObject(stopEvent_,0)!=WAIT_OBJECT_0){
    OVERLAPPED op={};op.hEvent=event;ResetEvent(event);
    const DWORD filter=FILE_NOTIFY_CHANGE_FILE_NAME|FILE_NOTIFY_CHANGE_DIR_NAME|FILE_NOTIFY_CHANGE_LAST_WRITE|FILE_NOTIFY_CHANGE_SIZE|FILE_NOTIFY_CHANGE_CREATION;
    if(!ReadDirectoryChangesW(directory_,buffer.data(),static_cast<DWORD>(buffer.size()),TRUE,filter,nullptr,&op,nullptr)){
      DWORD e=GetLastError();if(e!=ERROR_IO_PENDING){emit(e==ERROR_NOTIFY_ENUM_DIR?FileAction::Overflow:FileAction::Error,{},e);if(e!=ERROR_NOTIFY_ENUM_DIR)break;continue;}
    }
    if(!ready){ready=true;SetEvent(readyEvent_);}
    HANDLE waits[]={stopEvent_,event};const DWORD ready=WaitForMultipleObjects(2,waits,FALSE,INFINITE);
    if(ready!=WAIT_OBJECT_0+1){CancelIoEx(directory_,&op);WaitForSingleObject(event,INFINITE);break;}
    DWORD bytes=0;if(!GetOverlappedResult(directory_,&op,&bytes,FALSE)){
      DWORD e=GetLastError();if(e==ERROR_OPERATION_ABORTED&&WaitForSingleObject(stopEvent_,0)==WAIT_OBJECT_0)break;
      emit(e==ERROR_NOTIFY_ENUM_DIR?FileAction::Overflow:FileAction::Error,{},e);if(e!=ERROR_NOTIFY_ENUM_DIR)break;continue;
    }
    if(!bytes){emit(FileAction::Overflow,{},ERROR_NOTIFY_ENUM_DIR);continue;}
    std::size_t offset=0;bool invalid=false;
    while(offset<bytes){
      const auto fixed=offsetof(FILE_NOTIFY_INFORMATION,FileName);
      if(bytes-offset<fixed){invalid=true;break;}
      auto* item=reinterpret_cast<FILE_NOTIFY_INFORMATION*>(buffer.data()+offset);
      if(item->FileNameLength%sizeof(wchar_t)!=0 || item->FileNameLength>bytes-offset-fixed){invalid=true;break;}
      auto action=actionOf(item->Action);if(action==FileAction::Error){invalid=true;break;}
      std::wstring relative(item->FileName,item->FileNameLength/sizeof(wchar_t));
      if(!isIgnoredRelativePath(relative))emit(action,relative);
      if(!item->NextEntryOffset)break;
      if(item->NextEntryOffset<fixed || item->NextEntryOffset>bytes-offset){invalid=true;break;}
      offset+=item->NextEntryOffset;
    }
    if(invalid)emit(FileAction::Overflow,{},ERROR_INVALID_DATA);
  }
  CloseHandle(event);running_=false;if(!ready)SetEvent(readyEvent_);
}
const char* fileActionName(FileAction action){switch(action){case FileAction::Created:return "created";case FileAction::Modified:return "modified";case FileAction::Deleted:return "deleted";case FileAction::RenameFrom:return "rename-from";case FileAction::RenameTo:return "rename-to";case FileAction::Overflow:return "overflow";default:return "error";}}
}  // namespace lifelog
