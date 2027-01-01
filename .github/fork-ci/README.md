# Fork 的 CI

Fork 自己的工作流都叫 `fork-*.yml`，名称以类别开头，在 Actions 侧栏里按类别排在一起。其余工作流来自上游，在 fork 里大多已停用，文件保持原样，以免同步时冲突。

| 类别 | 工作流 | 何时运行 | 作用 |
| --- | --- | --- | --- |
| Fork CI | [Fork CI](../workflows/fork-ci.yml) | PR、默认分支推送、每天 | 类型检查、lint、构建、静态检查、单元测试、Python SDK 测试 |
| Fork CI | [macOS helper](../workflows/fork-macos-helper-check.yml) | 改到 Computer Use 原生代码的 PR | 编译发布用的 macOS helper |
| Fork CI | [Host 交接](../workflows/fork-ci-handoff.yml) | 改动进程交接与安装兼容性的 PR | 在 Linux Docker 和原生 Windows、macOS 验证保留进程、终端与退出清理，不安装应用或使用签名凭据 |
| Fork CI | [Python runtime](../workflows/fork-ci-python-runtime.yml) | 改到构建脚本的 PR、每天 | 构建 Python SDK 的可执行文件并测试安装后的 wheel，约 25 分钟 |
| Fork CI | [failure triage](../workflows/fork-ci-triage.yml) | 定时任务失败后 | [启动一次诊断](../fork-ci-triage/README.md) |
| Fork Sync | [upstream](../workflows/fork-upstream-sync.yml)、[upstream recovery](../workflows/fork-upstream-catchup.yml) | 每小时、手动 | [合并上游](../fork-sync/README.md) |
| Fork Sync | [pi-ai](../workflows/fork-pi-ai-sync.yml)、[context-mode](../workflows/fork-context-mode-sync.yml) | 每天、改到对应包的 PR | 更新依赖版本 |
| Fork Release | [nightly request](../workflows/fork-nightly.yml)、[desktop and CLI](../workflows/fork-desktop-release.yml)、[build packages](../workflows/fork-build-release.yml) | 默认分支推送、每小时 | [构建并发布安装包](../fork-release/README.md) |

默认分支改名时，要同时改 `fork-ci.yml` 里写死的分支名。

## Fork CI 的任务

各任务同时开始，互不等待。类型检查用 `bun check`，lint 用 `bun lint` 执行 `.oxlintrc.json` 的规则，构建用 TypeScript 7。仓库没有单独的格式化工具，格式由 lint 的 `@stylistic` 规则检查，所以没有用到 `bun fmt`。

`topics` 任务检查 fork 改动的每个路径都已登记到 [`topics.toml`](../fork-sync/topics.toml)。漏登记的路径会让每小时的上游同步停下。

测试在 PR 上和默认分支上的跑法不同：

| | PR | 默认分支推送、每天、手动 |
| --- | --- | --- |
| 范围 | 改动能影响到的测试 | 全部测试 |
| 运行时 | `bun test`；[`times.json`](times.json) 的 `node` 列表用 Node | 全部用 Node，即产品的运行时 |
| 子进程 | 直接启动；`packages/subprocess/` 的测试经过 systemd 用户管理器 | 经过 systemd 用户管理器；大量调用 Git 的几个包（`plan.ts` 的 `GIT_TESTS`）直接启动 |
| 单个测试的时限 | Vitest 配置的默认值 | 90 秒，与上游一致，因为 systemd 让每条命令慢好几倍 |

在 Bun 上没通过的测试会在同一个任务里用 Node 再跑一次，以 Node 的结果为准。这不是重试：两个运行时不同，而产品只用 Node。任务会提示把这些文件加进 `node` 列表。

## 哪些测试会被选中

[`plan.ts`](plan.ts) 比较 PR 与它的基准提交，沿引用关系找出能受影响的测试。引用包括导入、配置里的包名、字符串里的路径，以及测试读取的目录。改动所在的包，测试全部运行。锁文件、Vitest 配置、共享测试脚本、补丁和 `.github/fork-ci/` 的改动，以及看不出由谁读取的根目录文件，会让全部测试运行。

分片按 `times.json` 里记录的时间均分，每个分片独立算出同一份计划。[`test.ts`](test.ts) 会核对计划里的每个文件都有结果，漏跑也算失败。

改动选择规则后，要故意改坏几个文件，确认全量运行里失败的测试都在选中的范围内。

## 更新时间记录

从一次成功的 Fork CI 下载全部 `test-times-*` 产物，解压到同一个目录，每个产物一个子目录，然后运行：

```sh
bun .github/fork-ci/record.ts <目录>
```

它更新每个文件的用时，并把在 Bun 上没有通过的文件加进 `node` 列表。先确认这些失败不是环境问题，再提交。

## 静态检查

[`checks.ts`](checks.ts) 运行上游 `ci-static` 里在 fork 上能通过的检查，以及 `.github/fork-*` 脚本自己的测试。下面这些检查在默认分支上本来就不通过，暂时没有列入，修好一项就可以加进去：

`verify-client-domain-graph`、`verify-cordis-root`、`verify-export-jsdoc`、`verify-locale-metadata`、`verify-md-links`、`verify-no-nested-ternary`、`verify-no-new-deprecated-api-uses`、`verify-no-unknown-casts`、`verify-optional-dependency-imports`、`verify-package-readme-model-experience`、`verify-package-readme-summaries`、`verify-persistence-formats`、`verify-type-equiv`、`verify-typed-errors`、`verify-v3-event-vocabulary`。
