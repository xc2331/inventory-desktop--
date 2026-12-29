#pragma once
#include "collector_store.h"
#include "window_timeline.h"
#include <string>

namespace lifelog {
// Single-writer pipeline. Hook callbacks should enqueue observations for this
// object rather than call it on the Win32 message-loop thread. On failure the
// caller must retry the same ordered input before sending later observations.
class CollectorPipeline {
 public:
  CollectorPipeline(CollectorStore& store,const std::string& sessionId,std::size_t maxPending=2000);
  bool observe(const WindowObservation& sample);
  bool transition(const StateTransition& state);
  bool flush();
  bool close(std::int64_t at);
  std::size_t pending() const {return timeline_.pending();}
 private:
  CollectorStore& store_;
  std::string sessionId_;
  WindowTimeline timeline_;
};
}  // namespace lifelog
