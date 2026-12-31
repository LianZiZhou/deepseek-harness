# Fork releases

默认分支每次推送和同步成功时都会请求 [Fork Release · nightly request](../workflows/fork-nightly.yml)。同步使用内置令牌推送时不会触发推送工作流，因此同步任务还会显式派发请求。也可手动运行它，省略 `sha` 即选择当前分支头。入口跳过过期提交、已在构建的提交和已有公开整包或补丁的提交。同一提交的失败任务可以重试。

[Fork Release · desktop and CLI](../workflows/fork-desktop-release.yml) 收到 `sync_sha` 和 `upstream_sha` 后，立即在 Linux x64、Windows x64 和 Apple Silicon 上运行 `package.py runtime <target>`。三个任务使用与整包相同的版本和更新通道，不构建 CLI、分发安装包或公证产物。新的运行时构建按分支取消旧矩阵，发布任务按提交排队。整包和补丁都在公开草稿前复核默认分支头和上传文件摘要。

发布任务沿默认分支第一父链找到最新完整 nightly，对比三个运行时索引的 `shellKey`。缺少基座、安装包不全、任一壳键不匹配或版本未递增时，整包构建等待分支自本次推送起静默 15 分钟（`NIGHTLY_QUIET_MINUTES`），然后仅为仍在分支头的提交构建。索引、包摘要或目标平台校验失败时任务报错，不用整包掩盖损坏的构建。

壳键全部匹配时，`fork-runtime-<完整提交 SHA>` 预发布只包含三对 `dsh-runtime-<target>.json` 和 `.pack`、`fork-release.json` 及 `SHA256SUMS`。每次刷新更新源时，`release.py feeds` 选择基座之后最新的同壳补丁，在三个 nightly 平台 YAML 顶层添加 `runtimePatch`。其中 `version` 是补丁版本，`url`、`size` 和 `sha512` 描述补丁索引，`compatibleFrom` 包含整包版本和匹配当前平台壳键的历史版本。安装包版本、下载地址、`runtime`、CLI JSON 和稳定通道仍取自完整发布。后续完整 nightly 会取代之前的补丁。

## Releases 页面保留哪些版本

| 类别 | 标题 | GitHub 类型 | 版本号 | 保留数量 |
| --- | --- | --- | --- | --- |
| 正式版 | `v<版本>` | Release | 与官方发布的版本号相同，官方的 RC 和 alpha 也算 | 版本号最高的 3 个 |
| Nightly 整包 | `Nightly <版本>` | Pre-release | 官方版本号加上 fork 的提交序号 | 默认分支上最新的 3 个 |
| 热更新补丁 | `Hot update <版本>` | Pre-release | 同 nightly | 最新整包之后的补丁，最多 3 个 |

每次刷新更新源并核对公开内容后，`release.py feeds` 才删除超出数量的发布，数量由 `KEEP_RELEASES` 决定。nightly 和补丁的标签一起删除；`fork-v<版本>` 标签保留，用来记录构建所用的提交。已删除的正式版不会重新构建。草稿、`fork-feed` 和其他前缀的发布不受影响。

Each packaging runner aligns the DSH release family to the selected checkout’s root package version before building. Fork-only packages therefore use the selected upstream release version even when their manifests in that checkpoint carry an earlier version. Apple Silicon preparation verifies that the checkout changes only those manifest versions. The signer checks the alignment record against the selected commit and the unsigned shell’s checkout metadata. The Linux Desktop build checks the TypeScript types for the whole release. The Windows and macOS builds skip that check, because it needs more memory than the macOS runner has and gives the same result on every platform.

Every upstream sync, including a recovery, a sync with nothing to integrate and a blocked one, then runs `release.py discover`. It requests a reconciliation run when an official version can be released and no active reconciliation run covers it. A published upstream version above every fork release that no fork commit can build appears as a warning and in the run summary. The hourly schedule of the release workflow retries failed builds and repairs feeds. Nightly runs build only their own commit.

Reconciliation discovers published upstream GitHub Releases with `dsh-v<version>` tags, including RCs. Starting at CI3 installation, it selects the first integrated upstream master checkpoint that contains the peeled tag and has the release version on both master and the fork. When a pull request merged upstream into its own branch first, its merge commit on the default branch counts as the checkpoint of the newest upstream master commit it added. Until a fork tag pins the source, CI3 builds the newest fork first-parent commit with that version before the next upstream checkpoint. The publisher creates the fork tag before its draft. A retry uses that tag’s commit, which must belong to the same checkpoint or be the first sync or CI3 installation commit at which both versions matched. Planning uses read-only access. For a manually created draft without a tag, create the fork tag at the draft’s intended commit before retrying. The publisher checks visible draft pins before uploading any files. The release manifest records the selected fork commit in `commit`, the integrated master commit in `upstreamCommit`, and the peeled tag SHA in `upstreamTagCommit`.

Creating a tag at a historical checkpoint can require GitHub's Workflows write permission. The publisher uses the [fork sync token](../fork-sync/README.md) to create tags when configured. The built-in workflow token handles release assets and updater feeds. If tag creation fails with HTTP 403, push the exact tag and commit from the failed publish job with an account authorized to tag that checkpoint, then re-run the failed jobs to reuse the verified artifacts.

Each `fork-v<version>` or `fork-nightly-<full fork SHA>` release includes Desktop installers and CLI archives for Linux x64, Windows x64, and Apple Silicon. macOS and Linux Desktop packages use the application ID `com.deepseek.dsh`. Windows keeps `io.github.lianzizhou.dsh-desktop` so the NSIS installer can upgrade existing fork installations in place. On Apple Silicon, install the DMG once. Desktop downloads subsequent updates as a ZIP containing the signed, notarized app. The DMG and the app in the ZIP each carry a stapled Apple notarization ticket. Both use the WWW LTD Developer ID Application certificate. Windows and Linux Desktop installers use unsigned packaging. Extract the CLI archive and run `dsh` or `dsh.cmd`; the archive includes Node and pnpm. `SHA256SUMS` and `fork-release.json` identify the bytes, source commits and package version.

The `fork-feed` release in `LianZiZhou/deepseek-harness` hosts updater metadata under `releases/download/fork-feed/`. Windows reads `<channel>.yml`, Linux reads `<channel>-linux.yml`, and Apple Silicon reads `<channel>-mac.yml` for releases with a signed update ZIP. The CLI and older Mac builds with release-page updates still read `<channel>.json`. The stable feed follows the highest official product version, including upstream prereleases. The nightly feed follows the newest built full-sync head in fork first-parent order. Each feed file points directly to an immutable fork release. The Linux feed entry carries the AppImage's `blockMapSize`, which publication reads from the blockmap that electron-builder embeds at the end of the AppImage; a missing or unreadable embedded blockmap stops publication. The signing job also delivers `dsh-desktop-mac-arm64-update.json`, the update metadata checked against the signed ZIP. When the packaged Host supports work handoff, that file carries `desktopHandoff` and `desktopHandoffFormats`; publication checks the version, size and SHA-512 again, records both fields on the ZIP asset in `fork-release.json`, and copies them to `<channel>-mac.yml`. Releases without these fields never receive them. Each release also carries `dsh-runtime-<target>.pack` and `dsh-runtime-<target>.json` for every Desktop target. `runtime_pack.py` builds them from the unsigned packaged application, checks every runtime file against the packaged `desktop-runtime.json`, and records the target's shell key in the index; macOS uses the unsigned application because signing skips the `dsh` tree. Publication checks each index against the release version and its pack asset and records the shell keys in `fork-release.json`. Reconciliation reads the shell keys of the 30 most recently published fork builds and adds a `runtime` entry, with the index URL and `compatibleFrom` versions, to each platform feed whose shell key matches one of them. The feed release's `runtime-history.json` records those keys, so clients on a build whose release was deleted still receive runtime updates. Only completed sets become public. Re-running reconciliation repairs interrupted uploads. GitHub replaces each public feed asset individually. If replacement is interrupted, that channel can be temporarily unavailable until reconciliation repairs it.

## macOS signing credentials

Use the WWW LTD Apple Developer team to issue a [Developer ID Application certificate](https://developer.apple.com/help/account/certificates/create-developer-id-certificates) from a [certificate signing request](https://developer.apple.com/help/account/certificates/create-a-certificate-signing-request). Import the downloaded certificate on the Mac that made the request and [export the certificate with its private key](https://support.apple.com/guide/keychain-access/import-and-export-keychain-items-kyca35961/mac) as a password-protected PKCS#12 file. In App Store Connect, generate a [Team API key](https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api) for notarization and download its private key.

Store these three values as repository Actions secrets in `LianZiZhou/deepseek-harness` with `gh secret set NAME --repo LianZiZhou/deepseek-harness`. The release workflow passes them by name to the reusable build workflow. Its macOS signing step runs on the fork’s default branch. Collaborators who can change workflows can also use repository secrets.

| Secret | Value |
| --- | --- |
| `FORK_MACOS_CERTIFICATE_BASE64` | Base64 of the WWW LTD Developer ID Application PKCS#12 export containing the private key |
| `FORK_MACOS_NOTARY_KEY_BASE64` | Base64 of the App Store Connect notarization API key file |
| `FORK_MACOS_SIGNING_ENV` | The dotenv settings below with the matching Apple team, certificate export password, and API key identifiers |

```dotenv
DSH_DESKTOP_MACOS_SIGNING_IDENTITY="WISDOM WORLD WORKSHOP LIMITED (TEAM_ID)"
DSH_DESKTOP_MACOS_TEAM_ID=TEAM_ID
CSC_LINK=../certificates/developer-id.p12
CSC_KEY_PASSWORD="P12_EXPORT_PASSWORD"
APPLE_API_KEY=../certificates/notarization.p8
APPLE_API_KEY_ID=API_KEY_ID
APPLE_API_ISSUER=ISSUER_ID
```

The build job checks that the release source belongs to the fork’s first-parent history. When the CLI includes Computer Use, it builds the arm64 release helper from that checkout before packing the unsigned Desktop app. Pull requests that change the helper or its build inputs compile it on the same macOS runner before merge. A separate signing runner checks out the workflow's control commit and accepts the built files as data. The built files include Desktop's texture addons and their build records, which the signer places under `apps/desktop/lib/native/darwin-arm64` for the packager's addon check. Desktop packaging keeps only the arm64 helper; older release sources stage both architectures, and the signer accepts either set. It signs and notarizes the included Computer Use helpers with the fork’s Developer ID and records their final bundle digests in the provider’s per-architecture receipts. It signs the native runtime, verifies the packaged files, and uses the Desktop packager to notarize the DMG and the app in the updater ZIP. Both must pass signature, stapling, and Gatekeeper checks. The credentials stay in a private temporary directory and are removed when signing ends. Publication downloads the signing job’s artifact by ID and verifies the SHA-256 of the DMG, ZIP, and ZIP blockmap against the job’s output. Missing credentials or failed verification prevent publication. Keep credential files and their base64 encodings outside Git and release artifacts.
