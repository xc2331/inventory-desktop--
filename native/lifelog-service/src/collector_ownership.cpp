#define WIN32_LEAN_AND_MEAN
#include "collector_ownership.h"
#include "pipe_name.h"
#include <sddl.h>
#include <vector>

namespace lifelog {
namespace {
PSECURITY_DESCRIPTOR userOnlyDescriptor(){
  HANDLE token=nullptr;if(!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token))return nullptr;
  DWORD bytes=0;GetTokenInformation(token,TokenUser,nullptr,0,&bytes);std::vector<unsigned char> data(bytes);
  if(!bytes||!GetTokenInformation(token,TokenUser,data.data(),bytes,&bytes)){CloseHandle(token);return nullptr;}CloseHandle(token);
  LPWSTR sid=nullptr;if(!ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid,&sid))return nullptr;
  std::wstring sddl=L"D:P(A;;GA;;;SY)(A;;GA;;;";sddl+=sid;sddl+=L")";LocalFree(sid);
  PSECURITY_DESCRIPTOR result=nullptr;if(!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(),SDDL_REVISION_1,&result,nullptr))return nullptr;return result;
}
}
CollectorOwnership::~CollectorOwnership(){release();}
OwnershipResult CollectorOwnership::acquire(const std::wstring& dataDir){
  if(mutex_)return OwnershipResult::Error;const auto pipe=pipeNameForDataDir(dataDir);if(pipe.empty())return OwnershipResult::Error;
  const auto pos=pipe.rfind(L"lifelog-");if(pos==std::wstring::npos)return OwnershipResult::Error;
  const auto name=L"Local\\"+pipe.substr(pos);
  auto descriptor=userOnlyDescriptor();if(!descriptor)return OwnershipResult::Error;
  SECURITY_ATTRIBUTES security={sizeof(security),descriptor,FALSE};SetLastError(ERROR_SUCCESS);HANDLE mutex=CreateMutexW(&security,TRUE,name.c_str());const DWORD error=GetLastError();LocalFree(descriptor);
  if(!mutex)return OwnershipResult::Error;if(error==ERROR_ALREADY_EXISTS){CloseHandle(mutex);return OwnershipResult::AlreadyRunning;}
  mutex_=mutex;ownerThread_=GetCurrentThreadId();return OwnershipResult::Acquired;
}
void CollectorOwnership::release(){
  if(!mutex_)return;
  // Releasing a Win32 mutex from another thread is invalid; close still avoids
  // a handle leak, but normal host lifecycle calls this on its owner thread.
  if(ownerThread_==GetCurrentThreadId())ReleaseMutex(mutex_);
  CloseHandle(mutex_);mutex_=nullptr;ownerThread_=0;
}
}  // namespace lifelog
