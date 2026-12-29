#include "file_buffer.h"
#include <algorithm>
#include <limits>
#include <stdexcept>

namespace lifelog {
FileBuffer::FileBuffer(std::size_t limit,std::int64_t debounceMs):limit_(limit),debounceMs_(debounceMs){
  if(!limit_||debounceMs_<0)throw std::invalid_argument("invalid file buffer configuration");
}
bool FileBuffer::push(const FileActivity& event){
  if(event.eventId.empty()||event.filePath.empty()||event.sessionId.empty()||event.ts<=0||event.updatedAt<event.ts||event.eventCount<1)return false;
  std::lock_guard<std::mutex> lock(mutex_);
  if(!queued_.empty()){
    auto& last=queued_.back();
    if(event.action=="change" && last.action=="change" && last.sessionId==event.sessionId && last.filePath==event.filePath
      && last.relativePath==event.relativePath && last.projectRoot==event.projectRoot && last.projectName==event.projectName && last.reason==event.reason
      && event.ts>=last.updatedAt && event.ts-last.updatedAt<=debounceMs_){
      if(event.eventCount>std::numeric_limits<int>::max()-last.eventCount)return false;
      last.updatedAt=event.updatedAt;last.eventCount+=event.eventCount;return true;
    }
  }
  if(queued_.size()+inFlight_.size()>=limit_)return false;
  queued_.push_back(event);return true;
}
std::vector<FileActivity> FileBuffer::beginBatch(std::size_t max){
  std::lock_guard<std::mutex> lock(mutex_);if(!inFlight_.empty()||!max)return {};
  const auto count=std::min({max,queued_.size(),static_cast<std::size_t>(200)});
  inFlight_.reserve(count);for(std::size_t i=0;i<count;++i){inFlight_.push_back(std::move(queued_.front()));queued_.pop_front();}
  return inFlight_;
}
bool FileBuffer::commitBatch(){std::lock_guard<std::mutex> lock(mutex_);if(inFlight_.empty())return false;inFlight_.clear();return true;}
bool FileBuffer::rollbackBatch(){std::lock_guard<std::mutex> lock(mutex_);if(inFlight_.empty())return false;for(auto i=inFlight_.rbegin();i!=inFlight_.rend();++i)queued_.push_front(std::move(*i));inFlight_.clear();return true;}
std::size_t FileBuffer::pending() const{std::lock_guard<std::mutex> lock(mutex_);return queued_.size()+inFlight_.size();}
}  // namespace lifelog
