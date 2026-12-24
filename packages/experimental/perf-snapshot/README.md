---
description: "Performance snapshot plugin for users and maintainers diagnosing high CPU or memory use of a running dsh application after the fact."
kind: "package-bundle"
---

# @deepseek-ai/dsh-perf-snapshot

English | [中文](README.zh.md)

## Summary

`dsh-perf-snapshot` samples the CPU and resident memory of every process in the tree that runs dsh, keeps the recent samples, and writes a snapshot directory when the load stays high or when a person runs `/perf-snapshot`. Each snapshot holds the usage history, the full process tree with command lines, Host runtime counters, and CPU profiles of the Host main thread and, on Desktop, of the main window that open in Chrome DevTools, so a CPU or memory spike can be examined after it has passed.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The installation includes **Performance snapshots** as an optional experimental bundle. In **Plugins → More**, turn it on to start sampling and register `/perf-snapshot`. It is off by default. Turning it off stops sampling and leaves saved snapshots on disk.

### Snapshots

Run `/perf-snapshot` in any Session to write a snapshot now, or `/perf-snapshot heap` to add a V8 heap snapshot of the Host. The command reply names the directory and lists the tree totals and the five busiest processes. Automatic snapshots are written when `sustainedSamples` consecutive samples reach `cpuThresholdPercent` or `memoryThresholdMiB`, at most once per `cooldownMs`; the Host log records each one.

Snapshots are written under `state/perf-snapshot` in the Harness home, one `snapshot-<time>-<reason>` directory each, where the reason is `manual`, `cpu`, or `memory`. Only the newest `maxSnapshots` directories are kept.

| File | Content |
|---|---|
| `summary.json` | Reason, time, the latest sample, the written files, and the parts that failed |
| `history.json` | The kept samples, oldest first: tree CPU and RSS, process count, Host heap and event-loop figures, and the five busiest processes |
| `processes.json` | Every process of the tree at capture time, busiest first, with PID, parent PID, CPU, RSS, and command line |
| `host.json` | Host PID, argv, versions, `process.memoryUsage()`, `process.resourceUsage()`, active handle counts, V8 heap and heap-space statistics, and system load and memory; a manual snapshot adds `heapUsedAfterGcBytes`, the heap still in use after a full garbage collection |
| `host.cpuprofile` | Host main-thread CPU profile of `cpuProfileMs`; load it in the Chrome DevTools Performance panel |
| `renderer.cpuprofile` | Desktop only: main-thread CPU profile of the main window over the same period as `host.cpuprofile`; look here first when the interface lags |
| `host.heapsnapshot` | Only with `/perf-snapshot heap` or `autoHeapSnapshot`; load it in the Chrome DevTools Memory panel |

Command lines in `processes.json` can contain secrets passed as arguments; review the directory before sharing it.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `processTree` | `parent` | `parent` samples the Host's parent and all its descendants, which on Desktop is the whole application including renderer and GPU processes; `host` samples the Host and its descendants |
| `sampleIntervalMs` | 5000 | Time between samples; at least 500 |
| `historySamples` | 120 | Samples kept and written to `history.json` |
| `autoCapture` | `true` | Whether sustained load writes snapshots |
| `cpuThresholdPercent` | 200 | Tree CPU, where 100 is one fully busy core |
| `memoryThresholdMiB` | 4096 | Tree resident memory |
| `sustainedSamples` | 3 | Consecutive high samples that write an automatic snapshot |
| `cooldownMs` | 600000 | Minimum time between automatic snapshots |
| `cpuProfileMs` | 5000 | Length of the Host and Desktop renderer CPU profiles; 0 records none; at most 60000 |
| `autoHeapSnapshot` | `false` | Whether automatic snapshots include a heap snapshot |
| `maxSnapshots` | 20 | Snapshot directories kept |
| `directory` | empty | Snapshot root; empty uses `state/perf-snapshot` under the Harness home |

A heap snapshot blocks the Host for seconds and needs memory comparable to the Host heap, so automatic snapshots omit it by default.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Configuration, its resolution, the sampling loop with the automatic trigger, and the `/perf-snapshot` command |
| [`src/process-table.ts`](src/process-table.ts) | Platform process-table readers and tree selection |
| [`src/windows-process-table.ts`](src/windows-process-table.ts) | Windows process-table reader and its system calls |
| [`src/monitor.ts`](src/monitor.ts) | Sample history, Host event-loop and heap figures, and the sustained-threshold rule |
| [`src/capture.ts`](src/capture.ts) | Snapshot files, the CPU profiles, and retention |

### Sampling

On Linux the reader walks `/proc` and computes CPU from the utime and stime tick deltas between two samples; a PID whose start time changed counts as a new process. On macOS and other POSIX systems it runs `ps -A -o pid=,ppid=,pcpu=,rss=,args=` once per sample and uses the kernel's recent CPU average. On Windows it lists processes with the Tool Help API and computes CPU from process-time deltas; a process that denies the query, such as a system service, keeps its row with zero CPU and memory, and a recorded parent that started after its child is ignored because Windows reuses PIDs. The tree is the root process and its transitive descendants by parent PID. Sampling runs on a timer that schedules the next sample after the previous one finishes, so samples never overlap; a sample that fails, or that does not find the root process, is logged and sampling continues.

### Capture

A capture takes a fresh sample, then records the CPU profile through an in-process `node:inspector` session, so it needs no debugging port. On Desktop it asks Electron Main through `desktopRendererProfiler` to record the main window during the same period; Main attaches Electron's debugger for the recording only. Only one capture runs at a time: a command during a capture reports that a snapshot is still being written, and an automatic trigger during a capture is skipped. Each file is written independently, and a failed part is listed in `summary.json` and the command reply instead of stopping the others.

</details>

-----

<a id="model-experience"></a>
## Model Experience

None. The plugin adds no tools, prompt text, or Session events; `/perf-snapshot` is a human command whose run and reply the command registry records like any other command.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **Profiles cover only the Host main thread and the Desktop main window** — child processes, other renderers, and a browser that opens the Web application have no profile, and Worker threads count toward their process in `processes.json`.
- **`ps` CPU on macOS is a decayed average** — a short burst appears smaller and lasts longer than in Linux tick deltas.
- **A `parent` tree of a terminal launch includes the shell** — when `dsh` runs directly from an interactive shell, the shell's other children are sampled too.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
