---
description: "性能快照插件，供用户和维护者事后排查运行中 dsh 应用的 CPU 或内存占用过高问题。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-perf-snapshot

[English](README.md) | 中文

## 概述

`dsh-perf-snapshot` 对运行 dsh 的进程树中每个进程采样 CPU 和常驻内存，保留最近的样本，并在负载持续偏高或用户运行 `/perf-snapshot` 时写入一个快照目录。每个快照包含占用历史、带命令行的完整进程树、Host 运行时计数，以及可在 Chrome DevTools 中打开的 CPU 性能分析：Host 主线程一份，在 Desktop 上还有主窗口一份，因此 CPU 或内存尖峰过去之后仍可排查。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

安装包自带实验性插件**性能快照**，默认关闭。在**插件 → 更多**中开启后开始采样，并提供 `/perf-snapshot` 命令。关闭后停止采样，已保存的快照仍保留在磁盘上。

### 快照

在任意会话中运行 `/perf-snapshot` 立即写入快照，运行 `/perf-snapshot heap` 额外写入 Host 的 V8 堆快照。命令回复给出目录，并列出进程树合计和最忙的五个进程。连续 `sustainedSamples` 个样本达到 `cpuThresholdPercent` 或 `memoryThresholdMiB` 时自动写入快照，每 `cooldownMs` 至多一次；Host 日志记录每一次。

快照写在 Harness 主目录的 `state/perf-snapshot` 下，每个快照一个 `snapshot-<时间>-<原因>` 目录，原因为 `manual`、`cpu` 或 `memory`。只保留最新的 `maxSnapshots` 个目录。

| 文件 | 内容 |
|---|---|
| `summary.json` | 原因、时间、最新样本、已写入的文件和失败的部分 |
| `history.json` | 保留的样本，最早的在前：进程树 CPU 和 RSS、进程数、Host 堆与事件循环数据，以及最忙的五个进程 |
| `processes.json` | 捕获时进程树中的每个进程，最忙的在前，含 PID、父 PID、CPU、RSS 和命令行 |
| `host.json` | Host 的 PID、argv、版本、`process.memoryUsage()`、`process.resourceUsage()`、活动句柄计数、V8 堆与堆空间统计，以及系统负载和内存；手动快照还包含 `heapUsedAfterGcBytes`，即一次完整垃圾回收后仍在使用的堆内存 |
| `host.cpuprofile` | 时长为 `cpuProfileMs` 的 Host 主线程 CPU 性能分析；在 Chrome DevTools 的 Performance 面板中加载 |
| `renderer.cpuprofile` | 仅 Desktop：主窗口主线程的 CPU 性能分析，与 `host.cpuprofile` 覆盖同一时段；界面卡顿时先看这个文件 |
| `host.heapsnapshot` | 仅在 `/perf-snapshot heap` 或 `autoHeapSnapshot` 时写入；在 Chrome DevTools 的 Memory 面板中加载 |

`processes.json` 中的命令行可能包含以参数传入的密钥；分享前请检查该目录。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `processTree` | `parent` | `parent` 采样 Host 的父进程及其全部后代，在 Desktop 上即整个应用，包括渲染进程和 GPU 进程；`host` 采样 Host 及其后代 |
| `sampleIntervalMs` | 5000 | 采样间隔；至少 500 |
| `historySamples` | 120 | 保留并写入 `history.json` 的样本数 |
| `autoCapture` | `true` | 负载持续偏高时是否写入快照 |
| `cpuThresholdPercent` | 200 | 进程树 CPU，100 表示一个核心满载 |
| `memoryThresholdMiB` | 4096 | 进程树常驻内存 |
| `sustainedSamples` | 3 | 触发自动快照的连续高负载样本数 |
| `cooldownMs` | 600000 | 两次自动快照的最短间隔 |
| `cpuProfileMs` | 5000 | Host 与 Desktop 渲染进程 CPU 性能分析的时长；0 表示不记录；至多 60000 |
| `autoHeapSnapshot` | `false` | 自动快照是否包含堆快照 |
| `maxSnapshots` | 20 | 保留的快照目录数 |
| `directory` | 空 | 快照根目录；为空时使用 Harness 主目录下的 `state/perf-snapshot` |

堆快照会让 Host 阻塞数秒，并需要与 Host 堆相当的内存，因此自动快照默认不包含它。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置及其解析、带自动触发的采样循环，以及 `/perf-snapshot` 命令 |
| [`src/process-table.ts`](src/process-table.ts) | 各平台的进程表读取与进程树选择 |
| [`src/windows-process-table.ts`](src/windows-process-table.ts) | Windows 进程表读取及其系统调用 |
| [`src/monitor.ts`](src/monitor.ts) | 样本历史、Host 事件循环与堆数据，以及持续阈值规则 |
| [`src/capture.ts`](src/capture.ts) | 快照文件、CPU 性能分析和保留策略 |

### 采样

在 Linux 上，读取器遍历 `/proc`，用两次采样之间 utime 和 stime 的时钟滴答差值计算 CPU；启动时间变化的 PID 视为新进程。在 macOS 和其他 POSIX 系统上，每次采样运行一次 `ps -A -o pid=,ppid=,pcpu=,rss=,args=`，使用内核的近期 CPU 平均值。在 Windows 上，它用 Tool Help API 列出进程，并用进程时间的差值计算 CPU；拒绝查询的进程（例如系统服务）保留一行，CPU 和内存为 0；若记录的父进程比子进程启动得晚，则忽略该父进程，因为 Windows 会复用 PID。进程树是根进程及其按父 PID 传递的全部后代。采样由定时器在上一次采样结束后安排下一次，因此采样不会重叠；采样失败或找不到根进程时会记录日志，采样继续进行。

### 捕获

一次捕获先取一个新样本，再通过进程内的 `node:inspector` 会话记录 CPU 性能分析，因此不需要调试端口。在 Desktop 上，它还通过 `desktopRendererProfiler` 请求 Electron Main 在同一时段录制主窗口；Main 只在录制期间附加 Electron 的调试器。同一时间只运行一次捕获：捕获期间运行命令会提示快照仍在写入，捕获期间的自动触发会被跳过。每个文件独立写入，失败的部分列在 `summary.json` 和命令回复中，不会中止其他部分。

</details>

-----

<a id="model-experience"></a>
## 模型体验

无。此插件不添加工具、提示文本或会话事件；`/perf-snapshot` 是面向用户的命令，命令注册表像记录其他命令一样记录它的运行和回复。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- **性能分析只覆盖 Host 主线程和 Desktop 主窗口** — 子进程、其他渲染进程以及打开 Web 应用的浏览器没有性能分析；Worker 线程计入 `processes.json` 中所属的进程。
- **macOS 上 `ps` 的 CPU 是衰减平均值** — 短暂的尖峰比 Linux 滴答差值显得更小、持续更久。
- **从终端启动时 `parent` 树包含 shell** — 直接在交互式 shell 中运行 `dsh` 时，该 shell 的其他子进程也会被采样。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
