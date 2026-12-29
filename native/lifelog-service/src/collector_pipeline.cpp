#include "collector_pipeline.h"
#include <utility>

namespace lifelog {
CollectorPipeline::CollectorPipeline(CollectorStore& store,const std::string& sessionId,std::size_t maxPending)
  :store_(store),sessionId_(sessionId),timeline_(sessionId,maxPending){}
bool CollectorPipeline::observe(const WindowObservation& sample){return timeline_.observe(sample);}
bool CollectorPipeline::flush(){
  while(timeline_.pending()){
    const auto written=timeline_.flushBatch([&](const std::vector<WindowInterval>& batch){store_.writeWindows(batch);return true;});
    if(!written)return false;
  }
  return true;
}
bool CollectorPipeline::transition(const StateTransition& state){
  if(!timeline_.suspend("state:"+state.state) || !flush())return false;
  try{store_.writeState(state);return true;}catch(...){return false;}
}
bool CollectorPipeline::close(std::int64_t at){
  if(!timeline_.finish()||!flush())return false;
  try{store_.closeSession(sessionId_,at);return true;}catch(...){return false;}
}
}  // namespace lifelog
