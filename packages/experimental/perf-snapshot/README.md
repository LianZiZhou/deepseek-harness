---
description: "Performance snapshot plugin for users and maintainers diagnosing high CPU or memory use of a running dsh application after the fact."
kind: "package-reference"
---

# @deepseek-ai/dsh-perf-snapshot

English | [中文](README.zh.md)

## Summary

`dsh-perf-snapshot` samples the CPU and resident memory of every process in the tree that runs dsh, keeps the recent samples, and writes a snapshot directory when the load stays high or when a person runs `/perf-snapshot`. Each snapshot holds the usage history, the full process tree with command lines, Host runtime counters, and a Host main-thread CPU profile that opens in Chrome DevTools, so a CPU or memory spike can be examined after it has passed.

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
| `host.json` | Host PID, argv, versions, `process.memoryUsage()`, `process.resourceUsage()`, active handle counts, V8 heap and heap-space statistics, and system load and memory |
| `host.cpuprofile` | Host main-thread CPU profile of `cpuProfileMs`; load it in the Chrome DevTools Performance panel |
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
| `cpuProfileMs` | 5000 | Host CPU profile length; 0 records none; at most 60000 |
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
| [`src/monitor.ts`](src/monitor.ts) | Sample history, Host event-loop and heap figures, and the sustained-threshold rule |
| [`src/capture.ts`](src/capture.ts) | Snapshot files, the in-process CPU profile, and retention |

### Sampling

On Linux the reader walks `/proc` and computes CPU from the utime and stime tick deltas between two samples; a PID whose start time changed counts as a new process. On macOS and other POSIX systems it runs `ps -A -o pid=,ppid=,pcpu=,rss=,args=` once per sample and uses the kernel's recent CPU average. The tree is the root process and its transitive descendants by parent PID. Sampling runs on a timer that schedules the next sample after the previous one finishes, so samples never overlap; a failed sample is logged and sampling continues.

### Capture

A capture takes a fresh sample, then records the CPU profile through an in-process `node:inspector` session, so it needs no debugging port. Only one capture runs at a time: a command during a capture reports that a snapshot is still being written, and an automatic trigger during a capture is skipped. Each file is written independently, and a failed part is listed in `summary.json` and the command reply instead of stopping the others.

</details>

-----

<a id="model-experience"></a>
## Model Experience

None. The plugin adds no tools, prompt text, or Session events; `/perf-snapshot` is a human command whose run and reply the command registry records like any other command.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **Windows samples only the Host** — the Windows reader reports the Host process from `process.cpuUsage()` and does not enumerate child processes.
- **Profiles cover only the Host main thread** — child processes, Desktop renderers, and Worker threads appear in `processes.json` with their CPU and memory, without profiles.
- **`ps` CPU on macOS is a decayed average** — a short burst appears smaller and lasts longer than in Linux tick deltas.
- **A `parent` tree of a terminal launch includes the shell** — when `dsh` runs directly from an interactive shell, the shell's other children are sampled too.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
