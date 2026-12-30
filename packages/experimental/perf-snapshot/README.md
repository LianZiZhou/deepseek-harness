---
description: "Performance recording, live page, and snapshots for users and maintainers diagnosing lag, high CPU, or memory use of a running dsh application."
kind: "package-bundle"
---

# @deepseek-ai/dsh-perf-snapshot

English | [中文](README.zh.md)

## Summary

`dsh-perf-snapshot` samples the CPU and resident memory of every process in the tree that runs dsh, keeps the last 24 hours on disk, and shows them live on a **Performance** page, where a person can select a moment that lagged and see what was busy. When the load stays high, or on `/perf-snapshot`, it writes a snapshot directory with the usage history, the process tree, Host counters, and CPU profiles for Chrome DevTools of the Host and, on Desktop, the main window.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The installation includes **Performance snapshots** as an optional experimental bundle. In **Plugins → More**, turn it on to start sampling and recording, add the **Performance** page, and register `/perf-snapshot`. It is off by default. Turning it off stops all of them and leaves the recording and saved snapshots on disk.

### Performance page

Open the right sidebar of a Session and choose **Performance**. The page shows the last five minutes live, the last hour, or everything recorded, in four lanes: the share of time the windows were blocked by long frames, the share of time the Host main thread was busy, the CPU of all processes, and memory. Red marks are stalls of at least `stallThresholdMs`. Drag across the lanes to select a period; the lists below then cover that period only.

| List | Content |
|---|---|
| Stalls | When a window or the Host did not respond, for how long, and the script a window ran longest; choosing one selects its period and opens the functions |
| Functions | Scripts of the windows' long frames, and Host functions by their own time and by the time including calls |
| Processes | The current process tree, or the five busiest processes at the end of the selection |
| Snapshots | Saved snapshot directories |

**Save selection** writes the selected period as a snapshot, so a lag that has already passed can be shared; without a selection the button writes a snapshot of the present. The switch pauses the recording until the plugin restarts; the page then stays live but nothing is written.

### Snapshots

Run `/perf-snapshot` in any Session to write a snapshot now, or `/perf-snapshot heap` to add a V8 heap snapshot of the Host. The command reply names the directory and lists the tree totals and the five busiest processes. Automatic snapshots are written when `sustainedSamples` consecutive samples reach `cpuThresholdPercent`, `busyThresholdPercent`, or `memoryThresholdMiB`, at most once per `cooldownMs`; the Host log records each one.

Snapshots are written under `state/perf-snapshot` in the Harness home, one `snapshot-<time>-<reason>` directory each, where the reason is `manual`, `range` for a saved selection, `cpu`, `busy`, or `memory`. Only the newest `maxSnapshots` directories are kept.

| File | Content |
|---|---|
| `summary.json` | Reason, time, the latest sample, the written files, and the parts that failed |
| `history.json` | The kept samples, oldest first: tree CPU and RSS, process count, Host heap and event-loop figures, and the five busiest processes |
| `processes.json` | Every process of the tree at capture time, busiest first, with PID, parent PID, CPU, RSS, and command line |
| `host.json` | Host PID, argv, versions, `process.memoryUsage()`, `process.resourceUsage()`, active handle counts, V8 heap and heap-space statistics, and system load and memory; a manual snapshot adds `heapUsedAfterGcBytes`, the heap still in use after a full garbage collection |
| `host.cpuprofile` | Host main-thread CPU profile of `cpuProfileMs`; load it in the Chrome DevTools Performance panel |
| `renderer.cpuprofile` | Desktop only: main-thread CPU profile of the main window over the same period as `host.cpuprofile`; look here first when the interface lags |
| `recording/timeline.json` | Samples and stalls of the saved period; for other snapshots, of the last `historySamples` intervals |
| `recording/host-<from>-<to>-<busy>.cpuprofile.gz` | Host CPU profiles of the same period; the Chrome DevTools Performance panel opens them compressed |
| `host.heapsnapshot` | Only with `/perf-snapshot heap` or `autoHeapSnapshot`; load it in the Chrome DevTools Memory panel |

Command lines in `processes.json` and in the recording can contain secrets passed as arguments; review the directory before sharing it.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `processTree` | `parent` | `parent` samples the Host's parent and all its descendants, which on Desktop is the whole application including renderer and GPU processes; `host` samples the Host and its descendants |
| `sampleIntervalMs` | 5000 | Time between samples; at least 500 |
| `historySamples` | 120 | Samples kept and written to `history.json` |
| `autoCapture` | `true` | Whether sustained load writes snapshots |
| `cpuThresholdPercent` | 200 | Tree CPU, where 100 is one fully busy core |
| `memoryThresholdMiB` | 4096 | Tree resident memory |
| `busyThresholdPercent` | 70 | Share of time the Host main thread or a window is busy; one blocked window uses about one core and stays below `cpuThresholdPercent` |
| `sustainedSamples` | 3 | Consecutive high samples that write an automatic snapshot |
| `cooldownMs` | 600000 | Minimum time between automatic snapshots |
| `cpuProfileMs` | 5000 | Length of the Host and Desktop renderer CPU profiles; 0 records none; at most 60000 |
| `autoHeapSnapshot` | `false` | Whether automatic snapshots include a heap snapshot |
| `maxSnapshots` | 20 | Snapshot directories kept |
| `directory` | empty | Snapshot root; empty uses `state/perf-snapshot` under the Harness home |
| `recording` | `true` | Whether the recording is on when the plugin starts |
| `recordingHours` | 24 | Age beyond which recorded data is deleted |
| `recordingMaxMiB` | 256 | Disk space beyond which the oldest recorded data is deleted |
| `recordingProfileMs` | 60000 | Length of each Host CPU profile in the recording; 0 records none |
| `recordingProfileIntervalUs` | 10000 | Sampling interval of those profiles |
| `liveIntervalMs` | 1000 | Time between samples while a Performance page is open |
| `stallThresholdMs` | 200 | Shortest unresponsive period recorded as a stall |

A heap snapshot blocks the Host for seconds and needs memory comparable to the Host heap, so automatic snapshots omit it by default. The recording uses about 2% of one core and 25 MB of memory in an idle Host on Linux.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Configuration and the `/perf-snapshot` command |
| [`src/resolve.ts`](src/resolve.ts) | Runtime settings from the configuration |
| [`src/recorder.ts`](src/recorder.ts) | Sampling loop, live watchers, stalls, the automatic trigger, and captures |
| [`src/recording.ts`](src/recording.ts) | Recording files, retention, and reading earlier runs |
| [`src/timeline.ts`](src/timeline.ts) | Samples and stalls in memory, reduced for drawing |
| [`src/host-profiler.ts`](src/host-profiler.ts) | Continuous Host CPU profile, cut into segments |
| [`src/hotspots.ts`](src/hotspots.ts) | Busy functions of a period from several CPU profiles |
| [`src/host/controller.ts`](src/host/controller.ts), [`src/types.ts`](src/types.ts) | Remote of the page and its values |
| [`src/client/`](src/client) | Performance page and the window's reports |
| [`src/process-table.ts`](src/process-table.ts) | Platform process-table readers and tree selection |
| [`src/windows-process-table.ts`](src/windows-process-table.ts) | Windows process-table reader and its system calls |
| [`src/monitor.ts`](src/monitor.ts) | Sample history, Host main-thread and heap figures, blocked periods, and the sustained-threshold rule |
| [`src/capture.ts`](src/capture.ts) | Snapshot files, the CPU profiles, and retention |

### Sampling

On Linux the reader walks `/proc` and computes CPU from the utime and stime tick deltas between two samples; a PID whose start time changed counts as a new process. On macOS and other POSIX systems it runs `ps -A -o pid=,ppid=,pcpu=,rss=,args=` once per sample and uses the kernel's recent CPU average. On Windows it lists processes with the Tool Help API and computes CPU from process-time deltas; a process that denies the query, such as a system service, keeps its row with zero CPU and memory, and a recorded parent that started after its child is ignored because Windows reuses PIDs. The tree is the root process and its transitive descendants by parent PID. Sampling runs on a timer that schedules the next sample after the previous one finishes, so samples never overlap; a sample that fails, or that does not find the root process, is logged and sampling continues.

### Recording

Each Host run writes `state/perf-snapshot/recording/run-<start>-<pid>/`: hourly `samples-<time>.jsonl` files with one line per sample or stall, and one gzip-compressed CPU profile per `recordingProfileMs`, named with its period and busy time. Rotation starts the next profile before it ends the current one, because V8 rebuilds its function table, which can take 100 ms, whenever no profile is running. Data past `recordingHours` is deleted first, then the oldest data beyond `recordingMaxMiB`. Earlier runs are read when a page first asks for them, so they do not slow startup, and a damaged line or profile is skipped.

Host busy time is the main thread's CPU time, or the longest blocked period when that is longer. `performance.eventLoopUtilization()` is unsuitable while a CPU profile runs: on Linux the profiler's signals interrupt the idle wait, and an idle Host reads as about 50% busy.

Each visible window reports long animation frames and input delay at the sampling interval. The report names the plugin whose code started a long frame, which it finds by the function's offset in the joined plugin script.

### Capture

A capture takes a fresh sample, then records the CPU profile through an in-process `node:inspector` session, so it needs no debugging port. On Desktop it asks Electron Main through `desktopRendererProfiler` to record the main window during the same period; Main attaches Electron's debugger for the recording only. Only one capture runs at a time: a command during a capture reports that a snapshot is still being written, and an automatic trigger during a capture is skipped. Each file is written independently, and a failed part is listed in `summary.json` and the command reply instead of stopping the others.

</details>

-----

<a id="model-experience"></a>
## Model Experience

None, as the plugin observes processes and adds no tools, prompt text, or Session events, and `/perf-snapshot` is a human command that the command registry records.

#### KV Cache effect

No effect; the plugin never changes a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Profiles cover only the Host main thread and the Desktop main window** — child processes, other renderers, and a browser that opens the Web application have no profile, and Worker threads count toward their process in `processes.json`.
- **Window data needs long-animation-frame support** — Desktop and Chromium browsers report it; in Firefox and Safari the window lane stays empty. A hidden window reports nothing.
- **A window stall names the entry script only** — the browser reports the callback that started the work, not the functions it called; `renderer.cpuprofile` of a Desktop snapshot has those.
- **`ps` CPU on macOS is a decayed average** — a short burst appears smaller and lasts longer than in Linux tick deltas.
- **A `parent` tree of a terminal launch includes the shell** — when `dsh` runs directly from an interactive shell, the shell's other children are sampled too.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
