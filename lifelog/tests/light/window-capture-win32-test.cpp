#include "../../../native/lifelog-service/src/window_capture_win32.h"
#include <windows.h>
#include <cstdio>
#include <cstdlib>
#include <string>
using namespace lifelog;
int wmain(int argc,wchar_t** argv){
  auto denied=captureForegroundJpeg(nullptr,0,L"",[]{return false;});
  if(denied.status!=CaptureStatus::NotAuthorized || !denied.jpeg.empty())return 2;
  auto missing=captureForegroundJpeg(nullptr,0,L"",[]{return true;});
  if(missing.status!=CaptureStatus::NotForeground || !missing.jpeg.empty())return 3;
  if(argc==1){std::puts("PASS capture requires authorization and an exact foreground window");return 0;}
  const DWORD fixture=wcstoul(argv[1],nullptr,10);HWND fg=GetForegroundWindow();DWORD actual=0;GetWindowThreadProcessId(fg,&actual);
  wchar_t title[513]={};GetWindowTextW(fg,title,513);
  if(!fixture || actual!=fixture || std::wstring(title).rfind(L"LifeLog 12B Capture Fixture",0)!=0)return 4;
  auto wrong=captureForegroundJpeg(fg,fixture,L"wrong title",[]{return true;});
  if(wrong.status!=CaptureStatus::NotForeground || !wrong.jpeg.empty())return 5;
  int checks=0;auto revoked=captureForegroundJpeg(fg,fixture,title,[&]{return ++checks<2;});
  if(revoked.status!=CaptureStatus::NotAuthorized || !revoked.jpeg.empty())return 6;
  auto captured=captureForegroundJpeg(fg,fixture,title,[]{return true;});
  if(captured.status!=CaptureStatus::Ok || captured.jpeg.size()<100 || captured.jpeg[0]!=0xff || captured.jpeg[1]!=0xd8 || captured.width>1920 || captured.height>1080)return 7;
  std::printf("PASS fixture JPEG capture: bytes=%zu width=%u height=%u\n",captured.jpeg.size(),captured.width,captured.height);return 0;
}
