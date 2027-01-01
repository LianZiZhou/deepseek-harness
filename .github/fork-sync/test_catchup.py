"""Exercise tip checkpoints, derived-file rebuilds and blocker issues with local Git repositories."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import catchup
import patchqueue

# `catalog` is derived from `common`; the lockfile step records that it ran.
MANIFEST = f"""
[generated]
paths = ["catalog"]
commands = [[{sys.executable!r}, "-c", "open('catalog','w').write(open('common').read().upper())"]]
[lockfile]
paths = ["lock"]
commands = [[{sys.executable!r}, "-c", "open('lock','w').write('relocked')"]]
[[topic]]
id = "fork"
title = "Fork"
paths = ["common", "fork-*", "topic*", "*.md"]
[[topic]]
id = "extra"
title = "Extra"
paths = ["extra"]
"""


class CatchupTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(self.root)
        (self.root / "topics.toml").write_text(MANIFEST)
        environment = patch.dict(os.environ, {
            "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "Fixture", "GIT_AUTHOR_EMAIL": "fixture@example.org",
            "GIT_COMMITTER_NAME": "Fixture", "GIT_COMMITTER_EMAIL": "fixture@example.org",
            "GITHUB_REPOSITORY": "example/fork", "FORK_BRANCH": "fork",
            "GITHUB_OUTPUT": str(self.root / "output"),
        })
        environment.start()
        self.addCleanup(environment.stop)
        manifest = patch.object(patchqueue, "MANIFEST", self.root / "topics.toml")
        manifest.start()
        self.addCleanup(manifest.stop)
        self.source = self.root / "source"
        self.origin = self.root / "origin"
        catchup.git("init", "-q", "-b", "master", str(self.source))
        os.chdir(self.source)
        self.add_commit("common", "base")
        catchup.git("init", "-q", "--bare", str(self.origin))
        catchup.git("switch", "-qc", "fork")
        self.add_commit("common", "fork patch")
        catchup.git("push", "-q", str(self.origin), "fork")
        catchup.git("switch", "-q", "master")
        self.client = self.root / "runner"
        catchup.git("clone", "-q", "-b", "fork", str(self.origin), str(self.client))
        os.chdir(self.client)

    def add_commit(self, path, content, repo=None):
        repo = repo or self.source
        (repo / path).write_text(content)
        catchup.git("-C", str(repo), "add", path)
        catchup.git("-C", str(repo), "commit", "-qm", content)
        return catchup.git("-C", str(repo), "rev-parse", "HEAD")

    def remote(self, ref="fork"):
        result = subprocess.run(["git", "--git-dir", str(self.origin), "rev-parse", "--verify", "-q", ref],
                                text=True, stdout=subprocess.PIPE)
        return result.stdout.strip() or None

    def push_fork(self, path, content):
        """Commit on the runner's fork checkout and publish it, as a fork pull request would."""
        catchup.git("fetch", "-q", "origin", "fork")
        catchup.git("reset", "-q", "--hard", "FETCH_HEAD")
        self.add_commit(path, content, self.client)
        catchup.git("push", "-q", "origin", "HEAD:fork")

    def test_one_tip_checkpoint_records_the_queue_and_rebuilds_derived_files(self):
        self.push_fork("catalog", "hand-edited")
        self.push_fork("lock", "fork lock")
        self.add_commit("upstream-a", "first")
        target = self.add_commit("upstream-b", "second")
        before = self.remote()
        head, upstream = catchup.catchup("fork", str(self.source))
        self.assertEqual((self.remote(), upstream), (head, target))
        self.assertEqual(catchup.git("log", "-1", "--format=%P", head).split(), [before, target])
        self.assertEqual(catchup.git("log", "-1", "--format=%s", head), "Sync upstream: second (2 upstream commits)")
        queue = catchup.git("log", "-1", "--format=%(trailers:key=Fork-Queue,valueonly)", head)
        self.assertEqual(self.remote(catchup.QUEUE_BRANCH), queue)
        self.assertEqual(catchup.git("log", "-1", "--format=%(trailers:key=Fork-Topic,valueonly)", queue), "fork")
        self.assertEqual(catchup.git("show", f"{head}:catalog"), "FORK PATCH")
        self.assertEqual(catchup.git("show", f"{head}:lock"), "relocked")
        self.assertEqual(catchup.git("show", f"{head}:upstream-a"), "first")
        self.assertEqual(catchup.catchup("fork", str(self.source)), (head, target))

    def test_a_checkout_without_file_contents_integrates_upstream(self):
        catchup.git("-C", str(self.origin), "config", "uploadpack.allowFilter", "true")
        self.push_fork("fork-notes", "replaced")
        self.push_fork("fork-notes", "current")
        partial = self.root / "partial"
        catchup.git("clone", "-q", "--filter=blob:none", "-b", "fork", self.origin.as_uri(), str(partial))
        os.chdir(partial)
        missing = ("rev-list", "--objects", "--missing=print", "HEAD")
        self.assertIn("?", catchup.git(*missing))
        catchup.catchup("fork", str(self.source))
        self.assertIn("?", catchup.git(*missing))
        target = self.add_commit("upstream-a", "first")
        head, upstream = catchup.catchup("fork", str(self.source))
        self.assertEqual((self.remote(), upstream), (head, target))
        self.assertNotIn("?", catchup.git(*missing))
        self.assertEqual(catchup.git("show", f"{head}:fork-notes"), "current")

    def test_each_upstream_product_version_keeps_its_own_checkpoint(self):
        (self.source / "apps" / "desktop").mkdir(parents=True)
        unversioned = self.add_commit("upstream-a", "before any version")
        self.add_commit("apps/desktop/package.json", '{"version": "1.0.0"}')
        last_v1 = self.add_commit("upstream-b", "still 1.0.0")
        self.add_commit("apps/desktop/package.json", '{"version": "2.0.0"}')
        tip = self.add_commit("upstream-c", "still 2.0.0")
        head, _ = catchup.catchup("fork", str(self.source))
        integrated = catchup.git("log", "--first-parent", "--format=%(trailers:key=Fork-Upstream,valueonly)",
                                 head).split()
        self.assertEqual(integrated, [tip, last_v1, unversioned])
        self.assertEqual(catchup.git("log", "-1", "--format=%s", f"{head}~1"),
                         "Sync upstream: still 1.0.0 (2 upstream commits)")

    def test_topic_conflict_publishes_nothing_and_a_repaired_merge_is_kept(self):
        self.add_commit("extra", "clean upstream file")
        conflict = self.add_commit("common", "upstream change")
        before = self.remote()
        with self.assertRaises(catchup.TopicConflict) as error:
            catchup.catchup("fork", str(self.source))
        self.assertEqual(error.exception.upstream, conflict)
        self.assertEqual([(r["topic"], r["conflicts"], r["first_conflicting_upstream"])
                          for r in error.exception.results], [("fork", ["common"], conflict)])
        self.assertEqual(self.remote(), before)
        self.assertIsNone(self.remote(catchup.QUEUE_BRANCH))

        catchup.git("fetch", "-q", "origin", "fork")
        catchup.git("merge", "-q", "--ff-only", "FETCH_HEAD")
        failed = subprocess.run(["git", "merge", "--no-edit", "--no-commit", conflict], capture_output=True)
        self.assertEqual(failed.returncode, 1)
        Path("common").write_text("resolved fork patch")
        catchup.git("add", "common")
        self.assertEqual(patchqueue.finalize(patchqueue.Manifest(), conflict, ".", log=lambda _: None), [])
        catchup.git("commit", "-qm", "Resolve fork and upstream changes")
        catchup.git("push", "-q", "origin", "HEAD:fork")
        self.assertEqual(catchup.git("show", "HEAD:catalog"), "RESOLVED FORK PATCH")
        repair = self.remote()
        self.assertEqual(catchup.catchup("fork", str(self.source)), (repair, conflict))

        catchup.git("-C", str(self.source), "switch", "-qc", "topic")
        self.add_commit("topic", "side branch")
        catchup.git("-C", str(self.source), "switch", "-q", "master")
        self.add_commit("later", "released while resolving")
        catchup.git("-C", str(self.source), "merge", "--no-ff", "--no-edit", "topic")
        head, target = catchup.catchup("fork", str(self.source))
        self.assertTrue(catchup.ancestor(repair, head))
        self.assertTrue(catchup.ancestor(target, head))
        self.assertEqual(catchup.git("show", f"{head}:common"), "resolved fork patch")
        self.assertEqual(catchup.git("show", f"{head}:topic"), "side branch")

    def test_shared_topic_does_not_restore_a_file_deleted_by_the_fork(self):
        repo = str(self.source)
        catchup.git("-C", repo, "switch", "-qc", "topic")
        self.add_commit("topic-file", "shared topic")
        catchup.git("-C", repo, "switch", "-q", "fork")
        catchup.git("-C", repo, "merge", "--no-ff", "--no-edit", "topic")
        catchup.git("-C", repo, "rm", "-q", "topic-file")
        catchup.git("-C", repo, "commit", "-qm", "Drop topic file in fork")
        catchup.git("-C", repo, "push", "-q", str(self.origin), "fork")
        catchup.git("-C", repo, "switch", "-q", "master")
        self.add_commit("new", "new mainline change")
        catchup.git("-C", repo, "merge", "--no-ff", "--no-edit", "topic")
        head, _ = catchup.catchup("fork", repo)
        self.assertEqual(catchup.git("ls-tree", "--name-only", head, "topic-file"), "")

    def test_unowned_path_and_failed_rebuild_publish_nothing(self):
        self.push_fork("stray", "unassigned")
        self.add_commit("upstream-a", "first")
        before = self.remote()
        with self.assertRaises(catchup.UnownedPaths) as unowned:
            catchup.catchup("fork", str(self.source))
        self.assertEqual(unowned.exception.paths, ["stray"])

        catchup.git("rm", "-q", "stray")
        catchup.git("commit", "-qm", "Drop stray")
        catchup.git("push", "-q", "origin", "HEAD:fork")
        repaired = self.remote()
        self.assertNotEqual(repaired, before)
        (self.root / "topics.toml").write_text(MANIFEST.replace(
            "open('lock','w').write('relocked')", "import sys; print('resolver down'); sys.exit(3)"))
        with self.assertRaises(catchup.FinalizeFailed) as failed:
            catchup.catchup("fork", str(self.source))
        self.assertIn("resolver down", failed.exception.error.output)
        self.assertEqual(self.remote(), repaired)
        self.assertIsNone(self.remote(catchup.QUEUE_BRANCH))
        self.assertEqual(catchup.git("worktree", "list", "--porcelain").count("worktree "), 1)

    def test_remote_rejection_moves_neither_ref_and_stays_retryable(self):
        self.add_commit("rejected", "push denied")
        hook = self.origin / "hooks" / "pre-receive"
        hook.write_text('#!/bin/sh\nwhile read old new ref; do\n'
                        '  [ "$ref" = refs/heads/fork ] && git cat-file -e "$new:rejected" 2>/dev/null && exit 1\n'
                        'done\nexit 0\n')
        hook.chmod(0o755)
        before = self.remote()
        with self.assertRaises(subprocess.CalledProcessError):
            catchup.catchup("fork", str(self.source))
        self.assertEqual(self.remote(), before)
        self.assertIsNone(self.remote(catchup.QUEUE_BRANCH))
        hook.unlink()
        head, _ = catchup.catchup("fork", str(self.source))
        self.assertEqual(self.remote(), head)

    def gh(self, blockers, closed=None):
        commands = []
        real_command = catchup.command

        def record(*args, **kwargs):
            if args[0] == "gh":
                commands.append(args[2:4])
                return
            return real_command(*args, **kwargs)

        lists = {"open": blockers, "closed": closed or {}}
        return commands, [
            patch.object(catchup, "issues", side_effect=lambda repo, state="open": lists[state]),
            patch.object(catchup, "command", side_effect=record),
            patch.object(patchqueue, "UPSTREAM", str(self.source)),
        ]

    def run_with(self, patches, recovery=True):
        for p in patches:
            p.start()
        try:
            catchup.run(recovery)
        finally:
            for p in reversed(patches):
                p.stop()

    def test_recovery_closes_repaired_issues_and_reuses_the_topic_issue(self):
        integrated = self.add_commit("extra", "already integrated by a legacy repair")
        self.add_commit("common", "conflicting change")
        commands, patches = self.gh({(catchup.LEGACY_MARKER, integrated): 7,
                                     (catchup.TOPIC_MARKER, "extra"): 8,
                                     (catchup.FINALIZE_MARKER, None): 9},
                                    closed={(catchup.TOPIC_MARKER, "fork"): 11})
        catchup.git("fetch", "-q", str(self.source), "master")
        legacy = subprocess.run(["git", "merge", "-q", "--no-edit", integrated], capture_output=True)
        self.assertEqual(legacy.returncode, 0)
        catchup.git("push", "-q", "origin", "HEAD:fork")
        with self.assertRaises(catchup.TopicConflict):
            self.run_with(patches)
        self.assertEqual(commands, [("close", "7"), ("close", "8"), ("reopen", "11"), ("edit", "11")])

    def test_success_closes_every_new_style_blocker(self):
        self.add_commit("upstream-a", "first")
        commands, patches = self.gh({(catchup.TOPIC_MARKER, "fork"): 3, (catchup.FINALIZE_MARKER, None): 4,
                                     (catchup.UNOWNED_MARKER, None): 5})
        self.run_with(patches)
        self.assertEqual(sorted(commands), [("close", "3"), ("close", "4"), ("close", "5")])
        self.assertIn("head=", (self.root / "output").read_text())

    def test_hourly_pauses_before_fetch_and_recovery_edits_the_open_topic_issue(self):
        self.add_commit("common", "conflicting change")
        commands, patches = self.gh({(catchup.TOPIC_MARKER, "fork"): 42})
        with patch.object(catchup, "catchup") as sync:
            self.run_with(patches[:1], recovery=False)
            sync.assert_not_called()
        with self.assertRaises(catchup.TopicConflict):
            self.run_with(patches)
        self.assertEqual(commands, [("edit", "42")])
        self.assertFalse((self.root / "output").exists())


if __name__ == "__main__":
    unittest.main()
