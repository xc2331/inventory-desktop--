#pragma once
#include "window_timeline.h"
#include <memory>
#include <filesystem>
namespace lifelog {
struct Extras {
 struct Impl;
 std::unique_ptr<Impl> impl;
 Extras(std::filesystem::path db,std::filesystem::path profile,std::filesystem::path ui,std::string session);
 ~Extras();
 void reload();
 void reset();
 void sample(const WindowObservation&);
 void tick(const std::string& state);
 bool browser()const;
 bool analyzing()const;
};
int auxiliary(int argc,wchar_t** argv);
}
