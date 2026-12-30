# Fork 半分离同步方案：主题补丁队列

状态：**已采用方案 C，checkpoint 粒度为“跳到 upstream tip”**（2026-11-28 确认）。[`catchup.py`](catchup.py) 已改用主题队列；操作说明见 [README](README.md)。本文记录设计理由与验证数据。

## 1. 问题

现行同步（[README](README.md)、[`catchup.py`](catchup.py)）沿 upstream master 的 first-parent 历史逐个提交执行 `git merge-tree`，把 fork 对 upstream 的**整棵累积差异**一次性三方合并到新树上。fork 的改动没有被拆分成可独立维护的单元，所以：

- 只要有一个文件冲突，整次同步就停下，人工在默认分支上合并；
- 生成文件、双语哈希记录、`pnpm-lock.yaml` 几乎每次都冲突，但它们本来应该重新生成，而不是手工合并；
- 冲突 issue 只说明“哪个 upstream 提交冲突”，不说明“fork 的哪一块功能受影响”。

以下数据来自 `fork-v0.2.3-alpha.3` 发布前的追赶。upstream 从合入 PR #8062 的提交到合入 PR #9462 的提交，共前进 170 个 first-parent 提交。第 5 节给出这两个基点的复算命令。

| 度量 | 现行流程 |
| --- | --- |
| 人工合并次数 | **33** 次（`Merge upstream …` 提交） |
| 冲突文件累计 | **155** 个文件次 |
| 其中生成文件 | 49（`event-producer-consumer*.md` 各 15 次、`persistence-schema.json`、`config-catalog*`、`api-catalog.ts`、`slot-catalog.ts` 等） |
| 其中 `*.i18n.yaml` 配对哈希 | 38 |
| 其中 `pnpm-lock.yaml` | 4 |
| 只因生成文件 / 哈希 / lockfile 而停下的合并 | **14 / 33** |

也就是说，59% 的冲突文件次和 42% 的人工合并本可自动消除。剩下的才是真正的代码冲突。

## 2. fork 改动盘点

基准：`git diff fork-v0.2.3-alpha.3~3^2 fork-v0.2.3-alpha.3~1`（追赶完成后的 fork 相对当时 upstream 的全部改动），共 631 个文件：275 新增、355 修改、1 删除。下表按当时的主题划分统计，复算方法见第 5 节。

| 类别 | 文件数 | 说明 |
| --- | --- | --- |
| 生成文件 + 配对哈希 | 68 | 不进补丁；同步后统一重新生成 |
| lockfile | 1 | 取 upstream 的 lockfile，再按 fork 清单重新解析 |
| 14 个主题 | 562 | 每个路径只属于一个主题 |

| # | 主题 | 文件 | 其中改动 upstream 已有文件 | 性质 |
| --- | --- | --- | --- | --- |
| 1 | `fork-infra`：同步、发布、CI 门控 | 28 | 9 | 叠加层为主；对 upstream `ci.yml` 等只加 `if: github.repository` |
| 2 | `provider-sign-in`：pi-ai 登录贡献、授权 seam、Z.AI GLM Coding Plan | 52 | 14 | 新包 `llm-zai-coding-plan` + `settings-controller` 小改 |
| 3 | `pi-ai-catalog`：pi-ai 版本、依赖补丁、模型目录 | 32 | 26 | 依赖补丁与 Web 快照 |
| 4 | `reasoning-effort-ui`：推理等级 Auto/None/Custom | 18 | 17 | 纯 upstream 文件改动，最易与布局重构冲突 |
| 5 | `prompt-presets`：用户自有提示词预设、`/prompt-preset` | 135 | 32 | 两个新包 + `system-prompt` finalize 覆盖 |
| 6 | `agent-loop-hooks`：`Agent.resume()`、`agent/admit-context`、`agent/admit-messages` | 12 | 10 | 核心循环改动，与 upstream ToolStep 重写相撞 |
| 7 | `context-injections`：设置页开关 / 改写注入上下文 | 63 | 14 | 两个新包 + `ui-primitives` 表单字段 |
| 8 | `continue-command`：`/continue` | 14 | 0 | 纯叠加层 |
| 9 | `chat-ui`：随时 fork、Continue 按钮、会话相对图片路径 | 24 | 20 | upstream 文件改动 |
| 10 | `session-rewrite`：原地改写 Session、`session.context`、轨迹 Context 页 | 78 | 55 | 改动 upstream 文件最多的主题 |
| 11 | `permission-full-access`：完全访问免确认 | 9 | 7 | upstream 文件改动 |
| 12 | `desktop-release`：fork 桌面打包、签名、更新源、Linux Office 引擎 | 57 | 45 | fork 专用脚本 + 对 upstream 打包脚本的参数化改动 |
| 13 | `sidebar-edition`：品牌旁的版本标签 | 3 | 3 | 小改 |
| 14 | `integration`：workspace、bundle、tsconfig、目录生成器、架构文档的注册点 | 37 | 34 | 多个主题共享的接线，故意放在最后并保持最小 |

导出的补丁合计约 4.6 万行（含 diff 上下文），其中真正改动 upstream 已有文件的约 290 个；其余是 fork 新增的包、脚本、文档和测试（叠加层，几乎不会冲突）。

## 3. 方案比较

### A：upstream 镜像分支 + 可 rebase 的主题提交栈（stgit / patch queue）

`upstream` 镜像分支只做快进；`fork/stack` 分支 = upstream + 每个主题一个提交；同步时 `git rebase --onto <新 upstream>`，配合 `rerere`。

- 优点：每个主题是一个真实提交，冲突停在具体主题；`rerere` 复用重复冲突的解决。
- 缺点：栈分支必须改写历史，不能作为 nightly / Desktop 发布的来源，仍需一条追加式分支；日常开发 PR 无法自然地落到“栈里的某个提交”上，要么维护两份事实来源，要么要求所有人学会 fixup + autosquash；rebase 需要工作区，CI 中解决冲突的交接更复杂。

### B：`patches/fork/*.patch` 补丁文件 + 应用脚本（quilt）

仓库里保存 `series` 和每个主题的 `.patch`；同步 = 取 upstream 树 → 依次 `git apply --3way` → 重新生成 → 重建 lockfile。

- 优点：补丁本身可审阅、可单独删除；与 Debian / Chromium 的维护方式一致。
- 缺点：代码改动要以“diff 的 diff”审阅；补丁住在它所修改的树里；最大的 `prompt-presets` 补丁约 1.8 万行，二进制文件要 `--binary`；每次改代码都要 `refresh` 补丁，一旦忘记，补丁与默认分支就会分叉。

### C（推荐）：默认分支仍是唯一事实来源，主题补丁队列由清单派生

不改变日常开发方式：PR 照常合入默认分支。新增的唯一受维护工件是 [`topics.toml`](topics.toml)（路径 → 主题的映射）。每次同步：

1. 计算 fork 的改动 `diff(已集成 upstream, fork 头)`；
2. 按清单拆成互不相交的主题，生成文件和 lockfile 剔除；
3. 每个主题作为一个提交，用 `git merge-tree --merge-base` 三方重放到新的 upstream 提交上，得到“主题补丁队列”；
4. 重新生成生成物、重建 lockfile；
5. 以 `(上一个 fork 头, upstream 提交)` 为父提交写出 checkpoint，与现在完全相同。

- 优点：零迁移成本，历史仍然追加式；冲突天然只属于一个主题；生成物和 lockfile 不再参与合并；队列本身可以作为只读视图发布（`fork-sync/patches` 分支），满足“在主线上看到我们完整的 patches”。
- 缺点：主题粒度是**文件级**，一个文件只能属于一个主题（共享接线集中到 `integration`）；需要一个 `classify` 门禁保证清单覆盖所有改动。

需要说明的是：主题拆分本身不会让真正重叠的代码修改消失——单个文件仍是同样的三方合并。C 的收益来自四点：生成物与 lockfile 不再合并（见第 1 节的 59%）；冲突一次性停在 upstream tip 而不是逐提交停 33 次；冲突按主题隔离、命名并定位到具体 upstream PR；补丁面被显式统计，便于持续缩小（第 6 节）。

## 4. 采用方案的设计

### 4.1 分支与提交

| 引用 | 写入者 | 内容 | 是否改写 |
| --- | --- | --- | --- |
| `merge/upstream-0.2.2-rc.1` | 开发者 PR、同步工作流 | 发布来源；checkpoint 父提交为 `(上一个 fork 头, upstream 提交)` | 否，仅快进 |
| `fork-sync/patches` | 同步工作流 | upstream 提交 + 每个主题一个 `fork(<topic>)` 提交（`Fork-Topic:` trailer） | 是，只读视图，与 checkpoint 原子地一起推送 |

checkpoint 继续使用 `Fork-Upstream: <sha>`，新增 `Fork-Queue: <fork-sync/patches 提交>`。“上一个已集成 upstream”判定、祖先检查和发布规划读取的 first-parent 历史都不变，旧 checkpoint 历史天然兼容。

### 4.2 同步流程（[`catchup.py`](catchup.py)）

1. 取默认分支头 `F` 与 upstream tip `U1`，列出 `F` 尚未集成的 upstream first-parent 提交。
2. **停靠点**：一般只有 `U1` 一个；若待集成提交中 `apps/desktop/package.json` 的版本发生变化，每个版本的最后一个提交也各停一次。`release.py` 按“checkpoint 所集成 upstream 提交的产品版本”匹配 fork 稳定版，这样冲突积压期间跨过多个 upstream 发布时也不会漏发。
3. 对每个停靠点 `U`：以 `merge-base(F, U)` 为 base（覆盖 fork 先于 master 合入 upstream 主题分支的情况），按 `topics.toml` 拆分并逐主题 `git merge-tree` 重放；
   - 有未归属路径 → “Fork topics miss changed paths” issue；
   - 有冲突主题 → 每个主题一个 “Fork topic conflict” issue，正文列出冲突路径和 `--blame` 二分得到的首个冲突 upstream 提交；
   - 全部干净 → 在临时 worktree 中执行 `patchqueue.py finalize`：生成物与 lockfile 取 upstream 版本，`pnpm install --no-frozen-lockfile` 重新解析 lockfile 并安装依赖，运行生成命令，对与 upstream 不同的双语文档执行 `verify-translation-pairing --write`，再运行验证命令（配对检查与 `typecheck`）。失败 → “Fork sync rebuild failed” issue，附命令日志末尾；
   - 成功 → 写 checkpoint，`git push --atomic` 同时快进默认分支并以 lease 更新 `fork-sync/patches`。
4. 全部成功后派发 nightly（与现在相同）。

任何 blocker issue 未关闭时，定时运行跳过；**Fork Sync · upstream recovery** 以恢复模式运行，关闭本次运行证明已修复的 issue（不再冲突的主题、已通过的重建、已补齐的清单，以及旧式按提交的冲突 issue），对仍冲突的主题更新或重开 issue。

### 4.3 冲突解决

与现行流程相同，仍在默认分支上合并 issue 指出的 upstream 提交，但只需处理该主题的文件：

```sh
git merge --no-ff --no-commit BLOCKED_SHA
python3 .github/fork-sync/patchqueue.py finalize --upstream BLOCKED_SHA   # 自动解决生成物 / lockfile，列出剩余冲突
# 解决并暂存列出的主题文件
python3 .github/fork-sync/patchqueue.py finalize --upstream BLOCKED_SHA   # 重建生成物、lockfile、配对哈希并验证
git commit && git push
```

对单个文件而言，“主题内三方合并”与“整树合并”用的是同一个 merge base，所以本地 `git merge` 剩下的冲突正好是 issue 列出的主题文件，维护者无需理解队列结构。

### 4.4 生成文件与 lockfile

- `topics.toml` 的 `[generated]` 列出整文件生成的产物与 `**/*.i18n.yaml`；重放时保持 upstream 内容，之后由 17 个生成命令重建。生成文档的中文对侧（如 `capability-seams.zh.md`）由人工维护、生成器不会重写，所以留在主题里。在当前 `HEAD` 上把队列重放回自己的 upstream 并完整重建（安装、生成、配对、`typecheck`）约 9 分钟，结果与已提交内容只差三处：`slot-catalog.ts` 与客户端 `api-catalog.ts` 在最近的人工追赶中漏了重新生成（自动重建要消除的正是这类问题），`pnpm-lock.yaml` 刷新了 npm 的弃用说明。
- 文档中的生成区域（`docs/subsystems/*.md` 的 Cordis API 区域、`historical-formats/README*` 的 `persistence-format-index` 区域、`tsconfig.base.json` 的 `gen-tsconfig-paths` 区域）仍在主题补丁中；后续可在拆分时把区域内容还原为 base 版本，使补丁只含手写部分。
- 录制型快照（`apps/web/tests/expected/**`、`snapshots/web/**`）仍按普通文件合并；冲突时取 upstream 并重新录制。
- lockfile 永远不三方合并。React 19 这类升级造成 fork 新包解析或编译失败时，会在重建阶段以安装或 `typecheck` 失败的形式出现。

### 4.5 nightly 与 Desktop 发布

默认分支仍只快进；`fork-desktop-release.yml` 仍由同步成功后派发，输入仍是 `sync_sha` 与 `upstream_sha`；按版本停靠保证稳定版规划仍能找到每个 upstream 版本的 checkpoint。`fork-sync/patches` 不触发任何发布。

## 5. 原型验证

在含有 `fork-v0.2.3-alpha.3` 和 `fork-v0.2.3-alpha.4` 标签及完整历史的仓库根目录运行。`checkpoint` 是追赶前的最后一次同步，`base` 是它合入的 upstream（PR #8062）。`onto` 是目标 upstream（PR #9462），`integrated` 是完成追赶并重录快照后的 fork。脚本与清单取自原型提交，导出到临时目录，不切换分支。

```sh
release=fork-v0.2.3-alpha.3
checkpoint="$release~173"
base="$checkpoint^2"
onto="$release~3^2"
integrated="$release~1"
prototype=$(mktemp -d)
git archive fork-v0.2.3-alpha.4~24 .github/fork-sync | tar -x -C "$prototype"
patchqueue() { python3 "$prototype/.github/fork-sync/patchqueue.py" "$@"; }
git rev-list --first-parent --count "$base..$onto"
patchqueue classify --base "$onto" --head "$integrated"
patchqueue export --base "$onto" --head "$integrated" --out "$prototype/patches"
patchqueue queue --base "$base" --head "$checkpoint" --onto "$onto" --blame
```

下表保留当时一次重放的实测结果（约 3 秒，有冲突时命令返回 1）。与当时的统计相比，已提交的原型清单在第 2 节和本节都把一个文件从 `integration` 归入 `pi-ai-catalog`，总数不变。当前分支的清单按现有路径分类，不适合复算这组历史数据。

| 主题 | 文件 | 冲突 | 首个冲突 upstream 提交（`--blame`） |
| --- | --- | --- | --- |
| fork-infra | 28 | 0 | — |
| provider-sign-in | 52 | 3 | #9048 llm-pi-ai deployment provider rows |
| pi-ai-catalog | 32 | 6（4 个是录制快照） | #9048 |
| reasoning-effort-ui | 18 | 5 | #8894 models settings layout |
| prompt-presets | 135 | 6 | #8882 scoped tool registries |
| agent-loop-hooks | 12 | 3 | #8882 |
| context-injections | 63 | 2 | #9363 client platform rows layout |
| continue-command | 14 | 0 | — |
| chat-ui | 24 | 5 | #8406 unify tool call UI |
| session-rewrite | 78 | 7 | #9074 page input hooks |
| permission-full-access | 9 | 1 | #9451 Client packages as dynamic plugins |
| desktop-release | 57 | 5 | #9223 desktop channel convergence |
| sidebar-edition | 3 | 0 | — |
| integration | 40 | 9（3 个是 upstream 已吸收的 LibreOffice 脚本） | #6291 im-automation |

| 对比 | 停顿次数 | 冲突文件 |
| --- | --- | --- |
| 现行逐提交合并 | 33 | 155 文件次 |
| 现行算法但一次跳到 tip（整树 `merge-tree`） | 1 | 78 |
| 主题队列（剔除生成物 / 哈希 / lockfile） | 1 | 52，分属 11 个主题；中英成对文档按一处计为 41 处，其中录制快照 4 个、upstream 已吸收 3 个 |

另外两项核对：

- **往返一致**：把 `integrated` 的改动重放回 `onto`，除生成物与 lockfile 外与 `integrated` 逐字节相同，证明拆分不丢改动。
- **语义改动**：干净重放的结果与人工追赶后的 `integrated` 仍有 38 个文件不同（`ui-prompt-preset`、`ui-settings-context-injections` 改成 `/client` 导入与 React 19 适配、`sign-fork-macos.ts` 适配四参数构建配置、录制快照重录等）。这类改动任何文本合并都发现不了，所以 4.2 第 4 步必须包含 fork 包的构建与测试，并把失败归入对应主题。

## 6. 缩小补丁面（与同步改造并行）

补丁越少触碰 upstream 文件，冲突越少。按收益排序的候选：

1. **向 upstream 提交通用扩展点**：`Agent.resume()` 与 `agent/admit-context` / `agent/admit-messages` 瀑布（`agent-loop-hooks`）、`system-prompt` 的 finalize 覆盖（`prompt-presets`）、完全访问免确认的配置项（`permission-full-access`）。一旦被接受，对应主题只剩叠加层。
2. **fork 自有 bundle 叠加**：把 `packages/bundle/base|web-app/cordis.patch.yml` 中挂载 fork 插件的条目移到 fork 自有的 bundle / `deploy/cordis.patch.yml` overlay，`integration` 主题少一个高频冲突点。
3. **把功能从 upstream 包里移到 fork 包**：`session-rewrite` 改动 55 个 upstream 文件，其中 `session-controller` 的命令与远程命名空间可尝试做成独立插件包，只在注册点留一行接线；`reasoning-effort-ui` 与 `sidebar-edition` 优先用 slot 贡献而不是改组件。
4. **fork 文档独立成文**：fork 功能说明写入 fork 自有页面，upstream 文档（`architecture`、各包 README、`providers` 指南）只保留必要链接。本次 52 个冲突文件中有 22 个是 11 对中英 README / 文档。
5. **及时删除被 upstream 吸收的改动**：例如 upstream #9303（LibreOffice kit Linux glibc engine）已覆盖 fork 的 `scripts/libreoffice-*` 改动；`--blame` 指向的提交若已实现同等功能，应删除 fork 版本而不是合并。

## 7. 实施状态

1. **已完成**：`patchqueue.py`（`classify`、`queue --blame`、`export`、`finalize`）、`topics.toml`、按主题重放与按版本停靠的 `catchup.py`、三类 blocker issue、`fork-sync/patches` 视图分支、同步工作流的 Node / pnpm 环境，以及对应测试。
2. **合入默认分支后首次运行前**：确认分支规则允许同步身份强制推送 `fork-sync/patches`；旧式 `fork-upstream-conflict` issue 会在恢复模式下按原规则关闭。
3. **持续进行**：按第 6 节缩小补丁面，每完成一项更新 `topics.toml`。
