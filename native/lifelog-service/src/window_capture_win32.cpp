#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "window_capture_win32.h"
#include <wincodec.h>
#include <wrl/client.h>
#include <algorithm>
#include <cstring>
#include <limits>

namespace lifelog {
using Microsoft::WRL::ComPtr;
namespace {
struct ScreenDC {HDC value=GetDC(nullptr);~ScreenDC(){if(value)ReleaseDC(nullptr,value);}};
struct MemoryDC {HDC value=nullptr;~MemoryDC(){if(value)DeleteDC(value);}};
struct Bitmap {HBITMAP value=nullptr;~Bitmap(){if(value)DeleteObject(value);}};
struct Selection {HDC dc=nullptr;HGDIOBJ old=nullptr;~Selection(){if(dc&&old)SelectObject(dc,old);}};
bool permitted(const std::function<bool()>& f){try{return f&&f();}catch(...){return false;}}
bool interactiveDesktop(){HDESK d=OpenInputDesktop(0,FALSE,DESKTOP_READOBJECTS);if(!d)return false;wchar_t name[256]={};DWORD bytes=0;bool ok=GetUserObjectInformationW(d,UOI_NAME,name,sizeof(name),&bytes)!=FALSE;CloseDesktop(d);return ok&&_wcsicmp(name,L"Default")==0;}
bool foreground(HWND window,DWORD pid,const std::wstring& expectedTitle){
  DWORD actual=0;if(!window||!pid||expectedTitle.size()>512||GetForegroundWindow()!=window||!IsWindowVisible(window)||IsIconic(window)||!interactiveDesktop())return false;
  GetWindowThreadProcessId(window,&actual);if(actual!=pid)return false;
  const int length=GetWindowTextLengthW(window);if(length<0||length>512)return false;
  std::vector<wchar_t> title(static_cast<std::size_t>(length)+1,L'\0');if(length)GetWindowTextW(window,title.data(),length+1);
  return std::wstring(title.data())==expectedTitle;
}
}
CaptureResult captureForegroundJpeg(HWND window,DWORD pid,const std::wstring& expectedTitle,const std::function<bool()>& authorized){
  CaptureResult out;
  if(!permitted(authorized)){out.status=CaptureStatus::NotAuthorized;return out;}
  if(!foreground(window,pid,expectedTitle)){out.status=CaptureStatus::NotForeground;return out;}
  RECT r={};if(!GetWindowRect(window,&r))return out;
  const auto width=static_cast<std::int64_t>(r.right)-r.left,height=static_cast<std::int64_t>(r.bottom)-r.top;
  if(width<=0||height<=0 || width>8192 || height>8192 || width*height>16*1024*1024){out.status=CaptureStatus::TooLarge;return out;}
  ScreenDC screen;if(!screen.value)return out;MemoryDC dc;dc.value=CreateCompatibleDC(screen.value);if(!dc.value)return out;
  BITMAPINFO info={};info.bmiHeader.biSize=sizeof(BITMAPINFOHEADER);info.bmiHeader.biWidth=static_cast<LONG>(width);info.bmiHeader.biHeight=-static_cast<LONG>(height);info.bmiHeader.biPlanes=1;info.bmiHeader.biBitCount=32;info.bmiHeader.biCompression=BI_RGB;
  void* pixels=nullptr;Bitmap bitmap;bitmap.value=CreateDIBSection(screen.value,&info,DIB_RGB_COLORS,&pixels,nullptr,0);if(!bitmap.value||!pixels)return out;
  const auto total=static_cast<std::size_t>(width*height*4);std::memset(pixels,0,total);
  Selection selection;selection.dc=dc.value;selection.old=SelectObject(dc.value,bitmap.value);if(!selection.old||selection.old==HGDI_ERROR)return out;
  // PW_RENDERFULLCONTENT is 2 on supported Windows versions. There is no
  // fallback to copying the desktop when window capture fails.
  if(!PrintWindow(window,dc.value,2))return out;
  if(!permitted(authorized)){out.status=CaptureStatus::NotAuthorized;return out;}
  if(!foreground(window,pid,expectedTitle)){out.status=CaptureStatus::NotForeground;return out;}
  auto* raw=static_cast<std::uint8_t*>(pixels);bool nonblack=false;
  for(int y=0;y<16&&!nonblack;++y)for(int x=0;x<16;++x){const auto i=(static_cast<std::size_t>(height-1)*y/15*static_cast<std::size_t>(width)+static_cast<std::size_t>(width-1)*x/15)*4;if(raw[i]>3||raw[i+1]>3||raw[i+2]>3){nonblack=true;break;}}
  if(!nonblack){out.status=CaptureStatus::Empty;return out;}
  // Difference hash over 9 by 8 luminance samples.
  for(int y=0;y<8;++y){
    int prev=0;
    for(int x=0;x<=8;++x){
      auto p=raw+4*((height-1)*(2*y+1)/16*width+(width-1)*(2*x+1)/18);
      int l=p[0]+2*p[1]+p[2];
      if(x)out.hash=(out.hash<<1)|(prev>l);
      prev=l;
    }
  }
  HRESULT init=CoInitializeEx(nullptr,COINIT_MULTITHREADED);const bool uninit=SUCCEEDED(init);
  if(FAILED(init)&&init!=RPC_E_CHANGED_MODE){out.status=CaptureStatus::EncodingError;return out;}
  {
    ComPtr<IWICImagingFactory> factory;ComPtr<IWICBitmap> source;ComPtr<IWICBitmapScaler> scaler;ComPtr<IWICFormatConverter> converter;
    ComPtr<IStream> stream;ComPtr<IWICBitmapEncoder> encoder;ComPtr<IWICBitmapFrameEncode> frame;ComPtr<IPropertyBag2> properties;
    HRESULT hr=CoCreateInstance(CLSID_WICImagingFactory,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&factory));
    if(SUCCEEDED(hr))hr=factory->CreateBitmapFromMemory(static_cast<UINT>(width),static_cast<UINT>(height),GUID_WICPixelFormat32bppBGRA,static_cast<UINT>(width*4),static_cast<UINT>(total),raw,&source);
    const double scale=std::min({1.0,1920.0/static_cast<double>(width),1080.0/static_cast<double>(height)});
    const UINT targetWidth=std::max<UINT>(1,static_cast<UINT>(width*scale)),targetHeight=std::max<UINT>(1,static_cast<UINT>(height*scale));
    if(SUCCEEDED(hr))hr=factory->CreateBitmapScaler(&scaler);
    if(SUCCEEDED(hr))hr=scaler->Initialize(source.Get(),targetWidth,targetHeight,WICBitmapInterpolationModeFant);
    if(SUCCEEDED(hr))hr=factory->CreateFormatConverter(&converter);
    if(SUCCEEDED(hr))hr=converter->Initialize(scaler.Get(),GUID_WICPixelFormat24bppBGR,WICBitmapDitherTypeNone,nullptr,0,WICBitmapPaletteTypeCustom);
    if(SUCCEEDED(hr))hr=CreateStreamOnHGlobal(nullptr,TRUE,&stream);
    if(SUCCEEDED(hr))hr=factory->CreateEncoder(GUID_ContainerFormatJpeg,nullptr,&encoder);
    if(SUCCEEDED(hr))hr=encoder->Initialize(stream.Get(),WICBitmapEncoderNoCache);
    if(SUCCEEDED(hr))hr=encoder->CreateNewFrame(&frame,&properties);
    if(SUCCEEDED(hr)&&properties){PROPBAG2 option={};option.pstrName=const_cast<LPOLESTR>(L"ImageQuality");VARIANT value;VariantInit(&value);value.vt=VT_R4;value.fltVal=0.65f;properties->Write(1,&option,&value);VariantClear(&value);}
    if(SUCCEEDED(hr))hr=frame->Initialize(properties.Get());
    if(SUCCEEDED(hr))hr=frame->SetSize(targetWidth,targetHeight);
    WICPixelFormatGUID format=GUID_WICPixelFormat24bppBGR;
    if(SUCCEEDED(hr))hr=frame->SetPixelFormat(&format);
    if(SUCCEEDED(hr) && !IsEqualGUID(format,GUID_WICPixelFormat24bppBGR))hr=E_FAIL;
    if(SUCCEEDED(hr))hr=frame->WriteSource(converter.Get(),nullptr);
    if(SUCCEEDED(hr))hr=frame->Commit();if(SUCCEEDED(hr))hr=encoder->Commit();
    STATSTG stat={};if(SUCCEEDED(hr))hr=stream->Stat(&stat,STATFLAG_NONAME);
    HGLOBAL memory=nullptr;if(SUCCEEDED(hr))hr=GetHGlobalFromStream(stream.Get(),&memory);
    if(SUCCEEDED(hr) && (stat.cbSize.QuadPart==0 || stat.cbSize.QuadPart>10*1024*1024ULL))hr=E_FAIL;
    if(SUCCEEDED(hr)){
      const auto* data=static_cast<const std::uint8_t*>(GlobalLock(memory));
      if(!data)hr=E_FAIL;else{try{out.jpeg.assign(data,data+static_cast<std::size_t>(stat.cbSize.QuadPart));out.width=targetWidth;out.height=targetHeight;}catch(...){hr=E_OUTOFMEMORY;}GlobalUnlock(memory);}
    }
    out.status=SUCCEEDED(hr)?CaptureStatus::Ok:CaptureStatus::EncodingError;
  }
  if(uninit)CoUninitialize();
  if(out.status==CaptureStatus::Ok && !permitted(authorized)){std::vector<std::uint8_t>().swap(out.jpeg);out.width=out.height=0;out.status=CaptureStatus::NotAuthorized;}
  else if(out.status==CaptureStatus::Ok && !foreground(window,pid,expectedTitle)){std::vector<std::uint8_t>().swap(out.jpeg);out.width=out.height=0;out.status=CaptureStatus::NotForeground;}
  return out;
}
}  // namespace lifelog
