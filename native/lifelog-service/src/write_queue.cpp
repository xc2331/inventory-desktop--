#include "write_queue.h"
#include <algorithm>
#include <stdexcept>
#include <utility>

namespace lifelog {
WriteQueue::WriteQueue(std::size_t limit):limit_(limit){if(!limit_)throw std::invalid_argument("queue limit required");}
bool WriteQueue::pushState(const StateTransition& state){
  std::lock_guard<std::mutex> lock(mutex_);if(queued_.size()+inFlight_.size()>=limit_)return false;queued_.emplace_back(state);return true;
}
bool WriteQueue::pushWindows(const std::vector<WindowInterval>& windows){
  std::lock_guard<std::mutex> lock(mutex_);if(windows.size()>limit_-std::min(limit_,queued_.size()+inFlight_.size()))return false;
  for(const auto& w:windows)queued_.emplace_back(w);return true;
}
std::size_t WriteQueue::pending() const{std::lock_guard<std::mutex> lock(mutex_);return queued_.size()+inFlight_.size();}
bool WriteQueue::flush(CollectorStore& store,std::size_t maxBatch){
  if(!maxBatch)return false;
  std::vector<WriteOperation> batch;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if(!inFlight_.empty())return false;
    const auto n=std::min({maxBatch,queued_.size(),static_cast<std::size_t>(200)});
    if(!n)return true;
    batch.reserve(n);auto i=queued_.begin();for(std::size_t k=0;k<n;++k,++i)batch.push_back(*i);
    inFlight_=batch;for(std::size_t k=0;k<n;++k)queued_.pop_front();
  }
  bool ok=true;
  try{
    for(std::size_t i=0;i<batch.size();){
      if(std::holds_alternative<StateTransition>(batch[i])){store.writeState(std::get<StateTransition>(batch[i++]));continue;}
      std::vector<WindowInterval> windows;
      while(i<batch.size()&&std::holds_alternative<WindowInterval>(batch[i]))windows.push_back(std::get<WindowInterval>(batch[i++]));
      store.writeWindows(windows);
    }
  }catch(...){ok=false;}
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if(!ok)for(auto i=inFlight_.rbegin();i!=inFlight_.rend();++i)queued_.push_front(std::move(*i));
    inFlight_.clear();
  }
  return ok;
}
}  // namespace lifelog
