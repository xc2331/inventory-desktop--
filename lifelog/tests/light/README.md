# LifeLog 12-A experiments

This directory is experimental and is not connected to the application or
included as a replacement for the existing collector. The two window prototypes
accept an explicit test PID and record only foreground windows with titles
beginning `LifeLog 12A Fixture`. They do not implement the production data
pipeline, tray, browser or file collection, screenshots, or recovery.

`prototypes/node-window.cjs PID OUTPUT SECONDS` uses the existing native event
helper and `get-windows`. `prototypes/native-window.cpp` is a standalone Win32
comparison with the same fixture guard. The latter can be built with MSVC, for
example with `/std:c++17 /EHsc /O2 /MT` and `user32.lib`.

`idle-scheduler.js` is a separate scheduling building block. Its caller must
provide an atomic durable store and an abort-aware worker; it has no live
application wiring. Run its isolated regression with:

```text
node lifelog/tests/lifelog-light-scheduler.test.js
```

These experiments are not a production background service and should not be
used to collect real user activity.
