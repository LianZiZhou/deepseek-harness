---
description: "性能录制、实时页面和快照，供用户和维护者排查运行中 dsh 应用的卡顿、CPU 或内存占用过高问题。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-perf-snapshot

[English](README.md) | 中文

## 概述

`dsh-perf-snapshot` 对运行 dsh 的进程树中每个进程采样 CPU 和常驻内存，在磁盘上保留最近 24 小时，并在**性能**页面实时展示；用户可以选中卡顿的那一刻，查看当时在忙什么。负载持续偏高或运行 `/perf-snapshot` 时，它写入一个快照目录，包含占用历史、进程树、Host 计数，以及可在 Chrome DevTools 中打开的 CPU 性能分析：Host 一份，在 Desktop 上还有主窗口一份。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

安装包自带实验性插件**性能快照**，默认关闭。在**插件 → 更多**中开启后开始采样和录制，并提供**性能**页面和 `/perf-snapshot` 命令。关闭后这些全部停止，录制和已保存的快照仍保留在磁盘上。

### 性能页面

打开会话的右侧边栏，选择**性能**。页面可显示最近五分钟的实时数据、最近一小时或全部录制，分为四条曲线：窗口被长帧卡住的时间占比、Host 主线程忙碌的时间占比、全部进程的 CPU，以及内存。红色标记是不短于 `stallThresholdMs` 的卡顿。在曲线上拖动可选中一段时间，下方列表随之只覆盖这段时间。

| 列表 | 内容 |
|---|---|
| 卡顿 | 窗口或 Host 何时无响应、持续多久，以及窗口当时运行最久的脚本；点击一项会选中对应时段并打开耗时函数 |
| 耗时函数 | 窗口长帧中的脚本，以及按自身时间和含调用时间列出的 Host 函数 |
| 进程 | 当前进程树，或选区结束时最忙的五个进程 |
| 快照 | 已保存的快照目录 |

**保存选区**把选中的时段写成快照，因此已经过去的卡顿也能分享；没有选区时，按钮保存当前的快照。开关可暂停录制，直到插件重启；此时页面仍实时更新，但不写入任何内容。

### 快照

在任意会话中运行 `/perf-snapshot` 立即写入快照，运行 `/perf-snapshot heap` 额外写入 Host 的 V8 堆快照。命令回复给出目录，并列出进程树合计和最忙的五个进程。连续 `sustainedSamples` 个样本达到 `cpuThresholdPercent`、`busyThresholdPercent` 或 `memoryThresholdMiB` 时自动写入快照，每 `cooldownMs` 至多一次；Host 日志记录每一次。

快照写在 Harness 主目录的 `state/perf-snapshot` 下，每个快照一个 `snapshot-<时间>-<原因>` 目录，原因为 `manual`、`range`（保存的选区）、`cpu`、`busy` 或 `memory`。只保留最新的 `maxSnapshots` 个目录。

| 文件 | 内容 |
|---|---|
| `summary.json` | 原因、时间、最新样本、已写入的文件和失败的部分 |
| `history.json` | 保留的样本，最早的在前：进程树 CPU 和 RSS、进程数、Host 堆与事件循环数据，以及最忙的五个进程 |
| `processes.json` | 捕获时进程树中的每个进程，最忙的在前，含 PID、父 PID、CPU、RSS 和命令行 |
| `host.json` | Host 的 PID、argv、版本、`process.memoryUsage()`、`process.resourceUsage()`、活动句柄计数、V8 堆与堆空间统计，以及系统负载和内存；手动快照还包含 `heapUsedAfterGcBytes`，即一次完整垃圾回收后仍在使用的堆内存 |
| `host.cpuprofile` | 时长为 `cpuProfileMs` 的 Host 主线程 CPU 性能分析；在 Chrome DevTools 的 Performance 面板中加载 |
| `renderer.cpuprofile` | 仅 Desktop：主窗口主线程的 CPU 性能分析，与 `host.cpuprofile` 覆盖同一时段；界面卡顿时先看这个文件 |
| `recording/timeline.json` | 所保存时段的样本和卡顿；其他快照则为最近 `historySamples` 个采样间隔 |
| `recording/host-<开始>-<结束>-<忙碌时间>.cpuprofile.gz` | 同一时段的 Host CPU 性能分析；Chrome DevTools 的 Performance 面板可直接打开压缩文件 |
| `host.heapsnapshot` | 仅在 `/perf-snapshot heap` 或 `autoHeapSnapshot` 时写入；在 Chrome DevTools 的 Memory 面板中加载 |

`processes.json` 和录制中的命令行可能包含以参数传入的密钥；分享前请检查该目录。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `processTree` | `parent` | `parent` 采样 Host 的父进程及其全部后代，在 Desktop 上即整个应用，包括渲染进程和 GPU 进程；`host` 采样 Host 及其后代 |
| `sampleIntervalMs` | 5000 | 采样间隔；至少 500 |
| `historySamples` | 120 | 保留并写入 `history.json` 的样本数 |
| `autoCapture` | `true` | 负载持续偏高时是否写入快照 |
| `cpuThresholdPercent` | 200 | 进程树 CPU，100 表示一个核心满载 |
| `memoryThresholdMiB` | 4096 | 进程树常驻内存 |
| `busyThresholdPercent` | 70 | Host 主线程或窗口忙碌的时间占比；一个卡住的窗口约占一个核心，达不到 `cpuThresholdPercent` |
| `sustainedSamples` | 3 | 触发自动快照的连续高负载样本数 |
| `cooldownMs` | 600000 | 两次自动快照的最短间隔 |
| `cpuProfileMs` | 5000 | Host 与 Desktop 渲染进程 CPU 性能分析的时长；0 表示不记录；至多 60000 |
| `autoHeapSnapshot` | `false` | 自动快照是否包含堆快照 |
| `maxSnapshots` | 20 | 保留的快照目录数 |
| `directory` | 空 | 快照根目录；为空时使用 Harness 主目录下的 `state/perf-snapshot` |
| `recording` | `true` | 插件启动时是否开启录制 |
| `recordingHours` | 24 | 录制数据超过此时长即删除 |
| `recordingMaxMiB` | 256 | 录制占用超过此空间时，从最早的数据开始删除 |
| `recordingProfileMs` | 60000 | 录制中每份 Host CPU 性能分析的时长；0 表示不记录 |
| `recordingProfileIntervalUs` | 10000 | 这些性能分析的采样间隔 |
| `liveIntervalMs` | 1000 | 性能页面打开时的采样间隔 |
| `stallThresholdMs` | 200 | 记为卡顿的最短无响应时间 |

堆快照会让 Host 阻塞数秒，并需要与 Host 堆相当的内存，因此自动快照默认不包含它。在 Linux 上，录制让空闲的 Host 多占用约 2% 的单个核心和 25 MB 内存。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置和 `/perf-snapshot` 命令 |
| [`src/resolve.ts`](src/resolve.ts) | 由配置得出运行时设置 |
| [`src/recorder.ts`](src/recorder.ts) | 采样循环、实时观察者、卡顿、自动触发和捕获 |
| [`src/recording.ts`](src/recording.ts) | 录制文件、保留策略，以及读取之前的运行 |
| [`src/timeline.ts`](src/timeline.ts) | 内存中的样本和卡顿，以及用于绘图的精简 |
| [`src/host-profiler.ts`](src/host-profiler.ts) | 持续的 Host CPU 性能分析，切分为多段 |
| [`src/hotspots.ts`](src/hotspots.ts) | 从多份 CPU 性能分析汇总一段时间的耗时函数 |
| [`src/host/controller.ts`](src/host/controller.ts)、[`src/types.ts`](src/types.ts) | 页面的 Remote 及其数据 |
| [`src/client/`](src/client) | 性能页面和窗口上报 |
| [`src/process-table.ts`](src/process-table.ts) | 各平台的进程表读取与进程树选择 |
| [`src/windows-process-table.ts`](src/windows-process-table.ts) | Windows 进程表读取及其系统调用 |
| [`src/monitor.ts`](src/monitor.ts) | 样本历史、Host 主线程与堆数据、阻塞时段，以及持续阈值规则 |
| [`src/capture.ts`](src/capture.ts) | 快照文件、CPU 性能分析和保留策略 |

### 采样

在 Linux 上，读取器遍历 `/proc`，用两次采样之间 utime 和 stime 的时钟滴答差值计算 CPU；启动时间变化的 PID 视为新进程。在 macOS 和其他 POSIX 系统上，每次采样运行一次 `ps -A -o pid=,ppid=,pcpu=,rss=,args=`，使用内核的近期 CPU 平均值。在 Windows 上，它用 Tool Help API 列出进程，并用进程时间的差值计算 CPU；拒绝查询的进程（例如系统服务）保留一行，CPU 和内存为 0；若记录的父进程比子进程启动得晚，则忽略该父进程，因为 Windows 会复用 PID。进程树是根进程及其按父 PID 传递的全部后代。采样由定时器在上一次采样结束后安排下一次，因此采样不会重叠；采样失败或找不到根进程时会记录日志，采样继续进行。

### 录制

每次 Host 运行写入 `state/perf-snapshot/recording/run-<启动时间>-<pid>/`：按小时划分的 `samples-<时间>.jsonl`，每行一个样本或卡顿；以及每 `recordingProfileMs` 一份 gzip 压缩的 CPU 性能分析，文件名包含时段和忙碌时间。切换时先启动下一份再结束当前这份，因为只要没有性能分析在运行，V8 再次启动时就要重建函数表，可能耗时 100 毫秒。先删除超过 `recordingHours` 的数据，再从最早的开始删除超出 `recordingMaxMiB` 的部分。之前运行的数据在页面首次请求时才读取，因此不影响启动；损坏的行或性能分析会被跳过。

Host 忙碌时间取主线程的 CPU 时间；若最长的阻塞时段更长，则取后者。CPU 性能分析运行时不能使用 `performance.eventLoopUtilization()`：在 Linux 上，分析器的信号会打断空闲等待，空闲的 Host 会显示约 50% 忙碌。

每个可见窗口按采样间隔上报长动画帧和输入延迟。上报会写明是哪个插件的代码启动了长帧，依据是函数在合并插件脚本中的偏移量。

### 捕获

一次捕获先取一个新样本，再通过进程内的 `node:inspector` 会话记录 CPU 性能分析，因此不需要调试端口。在 Desktop 上，它还通过 `desktopRendererProfiler` 请求 Electron Main 在同一时段录制主窗口；Main 只在录制期间附加 Electron 的调试器。同一时间只运行一次捕获：捕获期间运行命令会提示快照仍在写入，捕获期间的自动触发会被跳过。每个文件独立写入，失败的部分列在 `summary.json` 和命令回复中，不会中止其他部分。

</details>

-----

<a id="model-experience"></a>
## 模型体验

无，因为此插件只观察进程，不添加工具、提示文本或会话事件；`/perf-snapshot` 是面向用户的命令，由命令注册表记录。

#### KV Cache 影响

无影响；此插件从不改变模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **性能分析只覆盖 Host 主线程和 Desktop 主窗口** — 子进程、其他渲染进程以及打开 Web 应用的浏览器没有性能分析；Worker 线程计入 `processes.json` 中所属的进程。
- **窗口数据需要浏览器支持长动画帧** — Desktop 和 Chromium 浏览器会上报；在 Firefox 和 Safari 中，窗口曲线为空。隐藏的窗口不上报。
- **窗口卡顿只写明入口脚本** — 浏览器报告的是启动这项工作的回调，而不是它调用的函数；Desktop 快照中的 `renderer.cpuprofile` 包含后者。
- **macOS 上 `ps` 的 CPU 是衰减平均值** — 短暂的尖峰比 Linux 滴答差值显得更小、持续更久。
- **从终端启动时 `parent` 树包含 shell** — 直接在交互式 shell 中运行 `dsh` 时，该 shell 的其他子进程也会被采样。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
