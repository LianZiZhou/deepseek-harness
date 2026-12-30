# Fork upstream sync

The hourly workflow integrates the tip of `deepseek-ai/deepseek-harness:master` in one checkpoint. It splits the fork's change, the difference between the fork head and its merge base with upstream, into the disjoint topics that [`topics.toml`](topics.toml) declares. Each topic is replayed onto the upstream tip as a separate three-way merge, so a conflict belongs to exactly one fork feature. Generated files, bilingual pairing records and `pnpm-lock.yaml` are never merged: they keep the upstream copy, then the workflow reinstalls dependencies, runs the generators, re-records the pairs that differ from upstream and runs the verification commands. The [proposal](patch-queue.md) records the design and its measurements.

Each checkpoint has the previous fork head and the integrated upstream commit as parents and carries `Fork-Upstream: <upstream sha>` and `Fork-Queue: <queue sha>` trailers. When the upstream Desktop product version changes within the pending commits, the last commit of each version also gets its own checkpoint, so fork stable releases still find a checkpoint at every upstream version. Checkpoints are pushed with a normal fast-forward push. The `fork-sync/patches` branch is a read-only view of the latest queue: the upstream commit followed by one `fork(<topic>)` commit per topic. It moves atomically with the checkpoint and is force-updated by every sync, so never base work on it.

Enable Actions and Issues on the fork. The workflows run from the fork's default branch. For upstream changes to files under `.github/workflows/`, configure the `FORK_SYNC_TOKEN` Actions secret with Contents and Workflows write access to this repository. Branch rules must permit the sync identity to push the default branch and to force-push `fork-sync/patches`. Issue management and release dispatch use the workflow's built-in token.

After each sync attempt, the workflow also looks for official versions to publish; see [Fork releases](../fork-release/README.md).

## Keep topics complete

Every path that the fork changes must match a topic, the `[generated]` list or the `[lockfile]` list; the first matching topic wins. A pull request that adds fork files outside the existing globs also updates `topics.toml`. Check the assignment locally:

```sh
git fetch --no-tags https://github.com/deepseek-ai/deepseek-harness.git master
python3 .github/fork-sync/patchqueue.py classify --base "$(git merge-base HEAD FETCH_HEAD)" --head HEAD
```

Keep the upstream `description` in upstream packages' `package.json` files. It sits next to `version`, so a fork edit conflicts with every upstream release.

A new generator output belongs in `[generated]` together with its command. Fork features stay in feature topics; only registration points that several topics share belong in `integration`.

## Resolve a blocked sync

A blocked sync pushes nothing for that upstream commit and opens one issue per blocker. While any blocker issue is open, scheduled runs skip the upstream fetch and nightly request; pushes to the default branch still request nightlies. A network, authentication or push failure fails the run and can be retried.

| Issue | Cause | Repair |
| --- | --- | --- |
| Fork topic conflict: `<topic>` | That topic's paths conflict with the upstream commit named in the issue. The issue lists the paths and the first upstream commit that conflicts. | Merge the commit as below and resolve only the listed paths. |
| Fork sync rebuild failed | Every topic applied, but installing, generating, pairing or verification failed. The issue shows the end of the failing command's log. | Merge the commit as below and fix the reported failure, usually a fork package that no longer builds against the new upstream. |
| Fork topics miss changed paths | `topics.toml` does not claim the listed paths. | Add them to a topic on the default branch; no merge is needed. |

1. Start on the fork's current default branch and fast-forward it to `origin`.
2. Fetch official master and merge the full commit SHA from the issue without committing. In the commands below, replace `BLOCKED_SHA` with that SHA.

   ```sh
   git pull --ff-only
   git fetch --no-tags https://github.com/deepseek-ai/deepseek-harness.git master
   git merge --no-ff --no-commit BLOCKED_SHA
   python3 .github/fork-sync/patchqueue.py finalize --upstream BLOCKED_SHA
   ```

   `finalize` first takes the upstream copy of every generated file and the lockfile, which also resolves their conflicts, and lists the topic paths that still conflict.
3. Resolve and stage those paths, then run the same `finalize` command again. It reinstalls dependencies, regenerates, re-records the pairing records and runs the verification commands from `topics.toml`, then stages the result.
4. Commit the merge and push it to the fork's default branch.
5. Run **Fork Sync · upstream recovery** from Actions. It integrates the latest upstream tip, including releases published during the repair. A fully successful recovery closes the resolved issues; a topic that conflicts again keeps or reopens its issue. Pushing the repair and the next successful hourly sync each request a nightly for the default-branch head.

Run the checkpoint, queue and recovery tests locally with `python3 -m unittest discover -s .github/fork-sync`. Replay the fork onto any upstream commit without changing refs with `python3 .github/fork-sync/patchqueue.py queue --base <merge base> --head <fork commit> --onto <upstream commit> --blame`.

## Daily pi-ai updates

[Fork Sync · pi-ai](../workflows/fork-pi-ai-sync.yml) checks the npm `latest` tag for `@earendil-works/pi-ai` daily at 00:43 UTC (08:43 Hong Kong). You can also run it from Actions on the fork's default branch. It checks the published package directly, so the fork can pick up new models before the hourly harness sync supplies them.

A newer stable version updates the adapter, lockfile, Desktop pin and generated provider metadata. The updater checks the existing patch against the published tarball and keeps the experimental OAR dependency at its own locked version. When OAR still pins the adapter's current release, the updater keeps that release's patch registration and release-age exclusions and marks its Desktop patch decision workspace-only. The Models and onboarding browser scenarios refresh the affected snapshots and replay them against the built application. After the browser, adapter and Desktop checks pass, a separate job pushes the tested changes in one commit. An up-to-date checkout produces no commit. Both sync workflows share a queue.

To reproduce an update, run `node .github/fork-sync/update-pi-ai.mjs VERSION` in a clean checkout, replacing `VERSION` with the exact npm release. If a release needs a patch or adapter change, resolve it on the default branch, then select **Run workflow** on that branch to check the new commit. Run the updater tests with `node --test .github/fork-sync/update-pi-ai.test.mjs`.
