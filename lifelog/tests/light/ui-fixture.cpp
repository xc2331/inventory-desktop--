#define UNICODE
#define _UNICODE
#include <windows.h>
#include <shellapi.h>
#include <string>
LRESULT CALLBACK proc(HWND h,UINT m,WPARAM w,LPARAM l){if(m==WM_CLOSE){DestroyWindow(h);return 0;}if(m==WM_DESTROY){PostQuitMessage(0);return 0;}return DefWindowProcW(h,m,w,l);}
int WINAPI wWinMain(HINSTANCE h,HINSTANCE,LPWSTR,int){
  int argc=0;auto argv=CommandLineToArgvW(GetCommandLineW(),&argc);std::wstring profile;
  for(int i=1;i<argc;i++){std::wstring a=argv[i];if(a.rfind(L"--user-data-dir=",0)==0)profile=a.substr(16);}LocalFree(argv);if(profile.empty())return 2;
  const auto marker=profile+L"\\fixture-started.txt";HANDLE file=CreateFileW(marker.c_str(),GENERIC_WRITE,0,nullptr,CREATE_ALWAYS,FILE_ATTRIBUTE_NORMAL,nullptr);if(file==INVALID_HANDLE_VALUE)return 3;CloseHandle(file);
  WNDCLASSW wc={};wc.hInstance=h;wc.lpfnWndProc=proc;wc.lpszClassName=L"LifeLog12BTestUI";if(!RegisterClassW(&wc))return 4;
  HWND window=CreateWindowW(wc.lpszClassName,L"LifeLog 12B UI fixture",WS_OVERLAPPEDWINDOW,0,0,200,100,nullptr,nullptr,h,nullptr);if(!window)return 5;ShowWindow(window,SW_SHOWNOACTIVATE);
  MSG m;while(GetMessageW(&m,nullptr,0,0)>0){TranslateMessage(&m);DispatchMessageW(&m);}return 0;
}
