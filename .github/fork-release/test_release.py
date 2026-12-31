"""Release selection against real first-parent merges, side-branch tags and packaged feed bytes."""

import base64
from contextlib import chdir
from fnmatch import fnmatchcase
import hashlib
from io import BytesIO
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zlib

import release
import runtime_pack

SHELL_KEY = "5" * 64


def raw_blockmap():
    compressor = zlib.compressobj(wbits=-zlib.MAX_WBITS)
    return compressor.compress(json.dumps({"version": "2", "files": []}).encode()) + compressor.flush()


def appimage_with_blockmap():
    blockmap = raw_blockmap()
    return b"AppImage payload" + blockmap + len(blockmap).to_bytes(4, "big")


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(chdir(tmp))
        self.git("init", "-q", "-b", "master")
        self.git("config", "user.name", "CI fixture")
        self.git("config", "user.email", "ci@example.invalid")
        self.git("config", "commit.gpgsign", "false")
        self.root = self.commit_version("1.0.0")
        self.git("branch", "fork")
        self.git("switch", "-qc", "release")
        self.rc = self.commit_version("1.1.0-rc.4")
        self.git("tag", "-a", "dsh-v1.1.0-rc.4", "-m", "RC")
        self.git("switch", "-q", "master")
        self.commit_file("master change", "master")
        self.master = self.merge("release")
        self.git("switch", "-q", "fork")
        self.commit_file("fork change", "fork")
        self.initial = self.merge("master")
        self.control = self.commit_file(".github/fork-release/release.py", "CI3 enabled")
        self.repair = self.commit_file("package fix", "repair before the next upstream merge")
        self.git("switch", "-q", "master")
        self.new_master = self.commit_file("later", "next upstream")
        self.git("switch", "-q", "fork")
        self.next = self.merge("master")
        self.tip = self.commit_file("fork fix", "latest fork-only change")
        self.tag = "dsh-v1.1.0-rc.4"
        self.tags = {self.tag: self.rc}
        self.published = {self.tag: {"published_at": "2026-11-18", "prerelease": True}}

    def git(self, *args):
        return subprocess.check_output(["git", *args], text=True).strip()

    def commit_file(self, name, content):
        path = Path(name)
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(content)
        self.git("add", name)
        self.git("commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def commit_version(self, version):
        return self.commit_file("apps/desktop/package.json", '{"version":"' + version + '"}')

    def merge(self, ref):
        self.git("merge", "-q", "--no-ff", "-m", "fixture checkpoint", ref)
        return self.git("rev-parse", "HEAD")

    def select(self, tags=None, publications=None, sync="", upstream="", activation=None, ref="HEAD", pins=None):
        rows = release.history(ref)
        master = set(self.git("rev-list", "--first-parent", "master").splitlines())
        captured = release.checkpoints(rows, master, activation or self.control)
        return release.select(rows, captured, self.tags if tags is None else tags,
                              self.published if publications is None else publications, pins or {}, sync, upstream)

    def test_side_branch_release_builds_first_captured_matching_tree(self):
        self.assertNotIn(self.rc, self.git("rev-list", "--first-parent", "master").splitlines())
        item, = self.select(ref=self.control)
        self.assertEqual((item["commit"], item["upstreamCommit"], item["upstreamTagCommit"]),
                         (self.control, self.master, self.rc))
        self.assertFalse(item["prerelease"])
        item, = self.select(activation=self.initial, ref=self.initial)
        self.assertEqual(item["commit"], self.initial)
        for ref in (self.repair, self.next, self.tip):
            item, = self.select(ref=ref)
            self.assertEqual((item["commit"], item["upstreamCommit"]), (self.repair, self.master))

    def test_upstream_merged_through_a_pull_request_is_a_checkpoint(self):
        self.git("switch", "-q", "master")
        older = self.commit_version("1.2.0-rc.1")
        newer = self.commit_version("1.2.0")
        self.git("switch", "-qc", "sync", "fork")
        self.merge("master")
        self.commit_file("sync fix", "repair on the pull request branch")
        self.git("switch", "-q", "fork")
        landed = self.merge("sync")
        self.git("switch", "-qc", "feature")
        self.commit_file("feature", "fork-only pull request")
        self.git("switch", "-q", "fork")
        feature = self.merge("feature")
        tags = {"dsh-v1.2.0-rc.1": older, "dsh-v1.2.0": newer}
        publications = dict.fromkeys(tags, self.published[self.tag])
        for ref in (landed, feature):
            item, = self.select(tags=tags, publications=publications, ref=ref)
            self.assertEqual((item["tag"], item["commit"], item["upstreamCommit"]), ("fork-v1.2.0", ref, newer))

    def test_versions_built_by_another_reconciliation_run_are_not_built_twice(self):
        items = [{"tag": "fork-v1.0.0-rc.1"}, {"tag": "fork-v1.0.0"}]
        run = {"id": 5, "status": "in_progress", "display_title": release.RECONCILIATION_TITLE}
        plan = {"name": "plan", "status": "completed"}
        build = {"name": "build (fork-v1.0.0, stable, 1.0.0) / publish", "status": "queued"}
        for name, active, jobs, before, expected in (
                ("building one version", run, [plan, build], None, items[:1]),
                ("not planned yet", run, [{**plan, "status": "queued"}], None, []),
                ("older run", run, [plan, build], 6, items[:1]),
                ("this run", run, [plan, build], 5, items),
                ("finished", {**run, "status": "completed"}, [plan, build], None, items),
                ("nightly", {**run, "display_title": f"Fork nightly {self.tip}"}, [plan, build], None, items)):
            with self.subTest(name), patch.object(release, "output", side_effect=[
                    json.dumps({"workflow_runs": [active]}), json.dumps({"jobs": jobs})]):
                self.assertEqual(release.unclaimed(items, before), expected)

    def test_discovery_requests_missing_releases_and_reports_versions_without_a_fork_commit(self):
        published = {"published_at": "2026-12-30"}
        publications = {"dsh-v1.1.0": published, "dsh-v1.2.0-rc.1": published, "dsh-v1.2.0": published,
                        "dsh-v1.3.0": {**published, "draft": True}, "vendor-v9.0.0": published}
        item = {"tag": "fork-v1.1.0", "commit": self.tip}
        for pending in ([item], []):
            summary = Path("summary")
            summary.unlink(missing_ok=True)
            with (self.subTest(pending=pending),
                  patch.dict(release.os.environ, DEFAULT_BRANCH="main", GITHUB_STEP_SUMMARY=str(summary)),
                  patch.object(release, "fetch_default_branch", return_value="fork"),
                  patch.object(release, "inventory", return_value=([item], pending)),
                  patch.object(release, "release_list", side_effect=[publications, {}]),
                  patch.object(release, "unclaimed", side_effect=lambda items: items),
                  patch.object(release, "output") as dispatch):
                release.discover()
                self.assertEqual(dispatch.call_count, len(pending))
                report = summary.read_text()
                self.assertLess(report.index("Upstream 1.2.0 is"), report.index("Upstream 1.2.0-rc.1 is"))
                self.assertNotIn("1.3.0", report)
                self.assertEqual("Requested fork-v1.1.0" in report, bool(pending))

    def test_inventory_fetches_and_peels_an_annotated_release_tag(self):
        for repo in (release.UPSTREAM, release.FORK):
            self.git("config", "--add", f"url.{Path.cwd().as_uri()}.insteadOf", f"https://github.com/{repo}.git")
        self.git("tag", "-a", "fork-v1.1.0-rc.4", self.control, "-m", "Fork RC")
        with patch.object(release, "release_list", side_effect=lambda repo: self.published if repo == release.UPSTREAM else {}):
            planned, pending = release.inventory("HEAD")
        item, = planned
        self.assertEqual(pending, planned)
        self.assertEqual((item["commit"], item["upstreamTagCommit"]), (self.control, self.rc))
        self.assertEqual(release.remote_tags(release.FORK, item["tag"]), {item["tag"]: self.control})
        self.assertNotEqual(self.git("rev-parse", f"refs/tags/{self.tag}"), self.rc)

    def test_integrated_upstream_follows_the_newest_checkpoint(self):
        self.git("config", "--add", f"url.{Path.cwd().as_uri()}.insteadOf", f"https://github.com/{release.UPSTREAM}.git")
        self.assertEqual(release.integrated(self.tip), self.new_master)
        self.assertEqual(release.integrated(self.repair), self.master)
        with self.assertRaisesRegex(ValueError, "CI3 installation"):
            release.integrated(self.initial)

    def test_skips_tags_without_publications_and_drafts(self):
        self.assertEqual(self.select(publications={}), [])
        self.assertEqual(self.select(publications={self.tag: {"draft": True}}), [])
        with self.assertRaisesRegex(ValueError, "no tag ref"):
            self.select(tags={})

    def test_defers_unmerged_tags_and_version_mismatch(self):
        self.git("switch", "-q", "release")
        future = self.commit_version("1.2.0")
        self.git("switch", "-q", "fork")
        self.assertEqual(self.select(tags={self.tag: future}), [])
        wrong = "dsh-v1.2.0"
        self.assertEqual(self.select(tags={wrong: self.rc}, publications={wrong: self.published[self.tag]}), [])

    def test_up_to_date_nightly_and_paused_or_stale_inputs(self):
        nightly, stable = self.select(sync=self.tip, upstream=self.new_master)
        self.assertEqual(nightly["tag"], "fork-nightly-" + self.tip)
        self.assertEqual(nightly["upstreamCommit"], self.new_master)
        self.assertEqual(stable["commit"], self.repair)
        self.assertEqual(self.select(sync=self.tip, upstream=self.new_master)[0], nightly)
        for sync, upstream in [(self.tip, self.master), (self.rc, self.new_master), (self.tip, "")]:
            with self.subTest(sync=sync, upstream=upstream), self.assertRaises(ValueError):
                self.select(sync=sync, upstream=upstream)

    def test_existing_pins_stay_in_the_original_upstream_checkpoint(self):
        tag = "fork-v1.1.0-rc.4"
        for sha in (self.initial, self.rc, self.next, self.tip):
            with self.subTest(sha=sha), self.assertRaisesRegex(ValueError, "outside"):
                self.select(pins={tag: sha})
        item, = self.select(pins={tag: self.control})
        self.assertEqual(item["commit"], self.control)
        self.assertEqual(release.unpublished([item], {tag: self.control}, {tag: {"draft": False}}), [])
        self.assertEqual(release.unpublished([item], {tag: self.control}, {tag: {"draft": True}}), [item])

    def test_existing_pin_at_first_version_matching_sync_survives_an_earlier_fork_version_repair(self):
        self.git("switch", "-qc", "legacy-fork", self.initial)
        self.commit_version("1.1.0-rc.3")
        activation = self.commit_file(".github/fork-release/release.py", "CI3 enabled")
        correction = self.commit_version("1.1.0-rc.4")
        original = self.merge("master")
        later_fork = self.commit_file("later fork work", "fork change")
        self.git("switch", "-q", "master")
        self.commit_file("another upstream change", "third checkpoint")
        self.git("switch", "-q", "legacy-fork")
        later_sync = self.merge("master")
        item, = self.select(activation=activation)
        self.assertEqual((item["commit"], item["upstreamCommit"]), (correction, self.master))
        item, = self.select(activation=activation, pins={item["tag"]: original})
        self.assertEqual((item["commit"], item["upstreamCommit"]), (original, self.new_master))
        for sha in (activation, later_fork, later_sync):
            with self.subTest(sha=sha), self.assertRaisesRegex(ValueError, "outside"):
                self.select(activation=activation, pins={item["tag"]: sha})

    def test_tagless_draft_resumes_only_at_an_eligible_explicit_sha(self):
        tag = "fork-v1.1.0-rc.4"
        self.git("config", f"url.{Path.cwd().as_uri()}.insteadOf", f"https://github.com/{release.UPSTREAM}.git")
        for target in (self.control, self.tip, "fork"):
            releases = {tag: {"draft": True, "target_commitish": target}}
            with self.subTest(target=target), patch.object(release, "remote_tags", return_value={}), \
                    patch.object(release, "release_list", side_effect=lambda repo: self.published if repo == release.UPSTREAM else releases):
                if target == self.control:
                    planned, pending = release.inventory("HEAD")
                    self.assertEqual(pending, planned)
                    self.assertEqual(pending[0]["commit"], self.control)
                else:
                    with self.assertRaises(ValueError):
                        release.inventory("HEAD")

    def package_downloads(self):
        directory = Path("fork-dist")
        directory.mkdir()
        signed_dir = Path.cwd() / "signed-dist"
        signed_dir.mkdir()
        for ext in ("dmg", "zip", "zip.blockmap"):
            name = "dsh-desktop-mac-arm64." + ext
            (signed_dir / name).write_bytes(b"signed " + name.encode())
        for name in release.asset_names() - release.SIGNED_MAC:
            (directory / name).write_text(name)
        (directory / release.APPIMAGE).write_bytes(appimage_with_blockmap())
        self.write_runtime(directory, "1.1.0-rc.4")
        return directory, signed_dir, self.write_updates(directory, signed_dir, "1.1.0-rc.4")

    @staticmethod
    def write_updates(directory, signed_dir, version, targets=tuple(release.DESKTOP), **fields):
        """写入各平台任务交付的更新元数据，只为 targets 附加 fields；返回全部签名文件的新摘要。"""
        for target, name, _ in release.FEED_PAYLOADS:
            folder = signed_dir if name in release.SIGNED_MAC else directory
            payload = (folder / name).read_bytes()
            digest = base64.b64encode(hashlib.sha512(payload).digest()).decode()
            (folder / release.UPDATES[target]).write_text(json.dumps({
                "version": version, "files": [{"url": name, "size": len(payload), "sha512": digest}],
            } | (fields if target in targets else {})))
        return release.signing_digests(signed_dir)

    @staticmethod
    def write_runtime(directory, version, keys=None):
        """Write a runtime pack and its index for each Desktop target, as the package jobs do."""
        for target in release.DESKTOP:
            pack = directory / runtime_pack.pack_name(target)
            pack.write_bytes(b"pack " + target.encode())
            index = {"schemaVersion": 1, "version": version, "shellKey": (keys or {}).get(target, SHELL_KEY),
                     "target": {"platform": {"mac-arm64": "darwin", "win-x64": "win32", "linux-x64": "linux"}[target],
                                "arch": target.split("-")[1]},
                     "pack": {"name": pack.name, "bytes": pack.stat().st_size,
                              "sha512": base64.b64encode(hashlib.sha512(pack.read_bytes()).digest()).decode()}}
            (directory / runtime_pack.index_name(target)).write_text(json.dumps(index))

    def test_channel_feeds_use_immutable_updater_payloads(self):
        directory, signed_dir, digests = self.package_downloads()
        for item in self.select(sync=self.tip, upstream=self.new_master):
            self.write_runtime(directory, item["version"])
            digests = self.write_updates(directory, signed_dir, item["version"])
            metadata = release.assemble_distribution(item, directory, signed_dir, digests)
            self.assertEqual(metadata["runtime"], dict.fromkeys(release.DESKTOP, SHELL_KEY))
            channel = item["channel"]
            feeds = release.update_files(metadata)
            self.assertEqual(set(feeds), {channel + ext for ext in (".json", ".yml", "-linux.yml", "-mac.yml")})
            self.assertEqual(feeds[channel + ".json"], metadata)
            for suffix, path in ((".yml", directory / "dsh-desktop-win-x64.exe"),
                                 ("-linux.yml", directory / "dsh-desktop-linux-x64.AppImage"),
                                 ("-mac.yml", signed_dir / "dsh-desktop-mac-arm64.zip")):
                with self.subTest(channel=channel, payload=path):
                    payload = path.read_bytes()
                    url = f"{release.BASE_URL}/{item['tag']}/{path.name}"
                    digest = base64.b64encode(hashlib.sha512(payload).digest()).decode()
                    entry = {"url": url, "sha512": digest, "size": len(payload)}
                    if path.name == release.APPIMAGE:
                        entry["blockMapSize"] = len(raw_blockmap())
                    self.assertEqual(feeds[channel + suffix], {
                        "version": item["version"], "path": url, "sha512": digest, "files": [entry],
                    })

    def test_each_feed_declares_only_its_own_packaged_handoff_formats(self):
        directory, signed_dir, _ = self.package_downloads()
        fields = {"desktopHandoff": 1, "desktopHandoffFormats": {
            "protocol": 1, "keptWork": 2, "parkedSessions": 1, "sessionFormat": 4}}
        for item in self.select(sync=self.tip, upstream=self.new_master):
            self.write_runtime(directory, item["version"])
            for targets in (tuple(release.DESKTOP), ("win-x64",), ("linux-x64",), ("mac-arm64",), ()):
                digests = self.write_updates(directory, signed_dir, item["version"], targets, **fields)
                metadata = release.assemble_distribution(item, directory, signed_dir, digests)
                feeds = release.update_files(metadata)
                for target, _, suffix in release.FEED_PAYLOADS:
                    with self.subTest(channel=item["channel"], targets=targets, target=target):
                        feed = feeds[item["channel"] + suffix + ".yml"]
                        self.assertEqual({key: feed[key] for key in fields if key in feed},
                                         fields if target in targets else {})

    def test_published_manifests_without_handoff_fields_never_gain_them(self):
        directory, signed_dir, digests = self.package_downloads()
        item, = self.select()
        metadata = release.assemble_distribution(item, directory, signed_dir, digests)
        # 旧发布没有 Windows 和 Linux 的更新元数据，清单中也没有对应资产。
        metadata["assets"] = [a for a in metadata["assets"] if a["name"] not in release.UPDATES.values()]
        for name, feed in release.update_files(metadata).items():
            if name.endswith(".yml"):
                self.assertTrue(set(release.HANDOFF_FIELDS).isdisjoint(feed))

    def test_rejects_update_metadata_for_other_bytes_or_with_unknown_formats(self):
        directory, signed_dir, _ = self.package_downloads()
        item, = self.select()
        for target, name in release.UPDATES.items():
            for label, version, fields, message in (
                    ("version", "1.0.0", {}, "does not describe"),
                    ("payload", item["version"], {"files": [{"url": "build", "size": 1, "sha512": "AAAA"}]}, "does not describe"),
                    ("two files", item["version"], {"files": [{}, {}]}, "does not describe"),
                    ("no formats", item["version"], {"desktopHandoff": 1}, "unknown handoff"),
                    ("no declaration", item["version"], {"desktopHandoffFormats": {"protocol": 1}}, "unknown handoff"),
                    ("later declaration", item["version"], {"desktopHandoff": 2, "desktopHandoffFormats": {"protocol": 1}},
                     "unknown handoff"),
                    ("format value", item["version"], {"desktopHandoff": 1, "desktopHandoffFormats": {"protocol": True}},
                     "unknown handoff")):
                self.write_updates(directory, signed_dir, item["version"])
                folder = signed_dir if name in release.SIGNED_MAC else directory
                path = folder / name
                path.write_text(json.dumps(json.loads(path.read_text()) | {"version": version} | fields))
                digests = release.signing_digests(signed_dir)
                with self.subTest(label, target=target), self.assertRaisesRegex(ValueError, f"{name} .*{message}"):
                    release.assemble_distribution(item, directory, signed_dir, digests)

    def test_rejects_update_metadata_of_another_target_and_missing_metadata(self):
        directory, signed_dir, digests = self.package_downloads()
        item, = self.select()
        windows, linux = (directory / release.UPDATES[target] for target in ("win-x64", "linux-x64"))
        own = linux.read_bytes()
        linux.write_bytes(windows.read_bytes())
        with self.assertRaisesRegex(ValueError, "does not describe"):
            release.assemble_distribution(item, directory, signed_dir, digests)
        linux.write_bytes(own)
        windows.unlink()
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            release.assemble_distribution(item, directory, signed_dir, digests)

    def test_dmg_only_manifests_keep_cli_windows_and_linux_feeds(self):
        directory, signed_dir, digests = self.package_downloads()
        for item in self.select(sync=self.tip, upstream=self.new_master):
            channel = item["channel"]
            self.write_runtime(directory, item["version"])
            digests = self.write_updates(directory, signed_dir, item["version"])
            metadata = release.assemble_distribution(item, directory, signed_dir, digests)
            metadata["assets"] = [a for a in metadata["assets"] if not a["name"].startswith("dsh-desktop-mac-arm64.zip")]
            appimage, = (a for a in metadata["assets"] if a["name"].endswith(".AppImage"))
            feeds = release.update_files(metadata)
            self.assertEqual(set(feeds), {channel + ext for ext in (".json", ".yml", "-linux.yml")})
            self.assertEqual(feeds[channel + ".json"], metadata)
            self.assertEqual(feeds[channel + "-linux.yml"]["files"], [
                {key: appimage[key] for key in ("url", "size", "sha512", "blockMapSize")}
            ])
            self.assertTrue(feeds[channel + ".yml"]["path"].endswith("/dsh-desktop-win-x64.exe"))

    def test_rejects_appimages_without_a_readable_embedded_blockmap(self):
        item, = self.select()
        for label, payload in (("missing", b"AppImage without trailer"),
                               ("unreadable", b"AppImage" + b"garbage!" + (8).to_bytes(4, "big"))):
            directory, signed_dir, digests = self.package_downloads()
            (directory / release.APPIMAGE).write_bytes(payload)
            with self.subTest(label), self.assertRaisesRegex(ValueError, "embedded blockmap"):
                release.assemble_distribution(item, directory, signed_dir, digests)
            shutil.rmtree(directory)
            shutil.rmtree(signed_dir)

    def test_runtime_offers_list_earlier_versions_with_the_same_shell(self):
        directory, signed_dir, digests = self.package_downloads()
        item, = self.select()
        metadata = release.assemble_distribution(item, directory, signed_dir, digests)
        other = "6" * 64
        history = [
            {"version": "1.1.0-rc.2", "runtime": dict.fromkeys(release.DESKTOP, SHELL_KEY)},
            {"version": "1.1.0-rc.3", "runtime": {**dict.fromkeys(release.DESKTOP, SHELL_KEY), "win-x64": other}},
            {"version": "1.1.0-rc.1"},
            {"version": item["version"], "runtime": dict.fromkeys(release.DESKTOP, SHELL_KEY)},
        ]
        feeds = release.update_files(metadata, history)
        for target, suffix, compatible in (("win-x64", ".yml", ["1.1.0-rc.2"]),
                                           ("linux-x64", "-linux.yml", ["1.1.0-rc.2", "1.1.0-rc.3"]),
                                           ("mac-arm64", "-mac.yml", ["1.1.0-rc.2", "1.1.0-rc.3"])):
            with self.subTest(target=target):
                index, = (a for a in metadata["assets"] if a["name"] == runtime_pack.index_name(target))
                self.assertEqual(feeds["stable" + suffix]["runtime"], {
                    "url": index["url"], "size": index["size"], "sha512": index["sha512"], "compatibleFrom": compatible,
                })
        self.assertNotIn("runtime", release.update_files(metadata, history[2:])["stable.yml"])

    def test_rejects_runtime_indexes_for_another_release(self):
        item, = self.select()
        for label, change in (("version", lambda index: index.update(version="1.0.0")),
                              ("pack digest", lambda index: index["pack"].update(sha512="AAAA")),
                              ("shell key", lambda index: index.update(shellKey="short"))):
            directory, signed_dir, digests = self.package_downloads()
            path = directory / runtime_pack.index_name("linux-x64")
            index = json.loads(path.read_text())
            change(index)
            path.write_text(json.dumps(index))
            with self.subTest(label), self.assertRaisesRegex(ValueError, "runtime pack"):
                release.assemble_distribution(item, directory, signed_dir, digests)
            shutil.rmtree(directory)
            shutil.rmtree(signed_dir)

    def test_feeds_read_recent_published_manifests_for_runtime_history(self):
        releases = {f"fork-nightly-{n}": {"draft": False, "published_at": f"2026-12-{n:02}"} for n in range(1, 40)}
        releases["fork-feed"] = {"draft": False, "published_at": "2026-12-31"}
        downloads = []

        def download(command, tag, *args):
            downloads.append(tag)
            if tag == "fork-nightly-39":
                raise subprocess.CalledProcessError(1, "gh")
            return json.dumps({"tag": tag, "version": f"1.0.{tag.rsplit('-', 1)[1]}", "runtime": {}})

        with patch.object(release, "gh_release", side_effect=download):
            history = release.runtime_history(releases)
            self.assertEqual(downloads, [f"fork-nightly-{n}" for n in range(39, 9, -1)])
            self.assertEqual([entry["tag"] for entry in history], [f"fork-nightly-{n}" for n in range(38, 9, -1)])
            # Deleting releases keeps their recorded entries, and recorded builds are not downloaded again.
            downloads.clear()
            retained = {tag: releases[tag] for tag in ("fork-nightly-38", "fork-nightly-37", "fork-feed")}
            retained["fork-nightly-40"] = {"draft": False, "published_at": "2026-12-40"}
            later = release.runtime_history(retained, history)
        self.assertEqual(downloads, ["fork-nightly-40"])
        self.assertEqual([entry["tag"] for entry in later], [f"fork-nightly-{n}" for n in (40, *range(38, 9, -1))])

    def test_feeds_select_the_newest_first_parent_nightly_and_pass_runtime_history(self):
        tag = f"fork-nightly-{self.git('rev-parse', 'HEAD')}"
        manifest = {"tag": tag, "channel": "nightly", "version": "1.0.0", "runtime": {}}
        content = {"version": "1.0.0"}
        recorded = [{"tag": "fork-nightly-deleted", "version": "0.9.0", "publishedAt": "2026-12-01", "runtime": {}}]
        assets = [{"name": name, "digest": "sha256:" + hashlib.sha256((json.dumps(data, indent=2) + "\n").encode()).hexdigest()}
                  for name, data in (("nightly.json", content), (release.HISTORY_FILE, recorded))]
        releases = {tag: {"draft": False, "published_at": "2026-12-20"},
                    release.FEED: {"draft": False, "assets": assets}}
        calls = []

        def download(command, tag, *args):
            calls.append((command, tag))
            return json.dumps(recorded if tag == release.FEED else manifest)

        with (patch.object(release, "fetch_default_branch", return_value="HEAD"),
              patch.object(release, "release_list", return_value=releases),
              patch.object(release, "runtime_history", return_value=recorded) as runtime_history,
              patch.object(release, "update_files", return_value={"nightly.json": content}) as update_files,
              patch.object(release, "gh_release", side_effect=download)):
            release.feeds()
        runtime_history.assert_called_once_with(releases, recorded)
        update_files.assert_called_once_with(manifest, recorded, None)
        self.assertEqual(calls, [("download", release.FEED), ("download", tag)])

    def test_releases_are_deleted_only_after_the_public_feed_is_verified(self):
        tags = [f"fork-nightly-{commit}" for commit, *_ in release.history("HEAD")][:4]
        releases = {tag: {"draft": False, "published_at": f"2026-12-{20 - n}"} for n, tag in enumerate(tags)}
        releases[release.FEED] = {"draft": False, "assets": []}
        uploaded, deleted = {}, []

        def exchange(command, tag, *args):
            if command == "download":
                return json.dumps({"tag": tag, "channel": "nightly", "version": "1.0.0", "assets": [], "runtime": {}})
            if command == "delete":
                deleted.append(tag)
            for path in map(Path, args[:-1] if command == "upload" else ()):
                uploaded[path.name] = path.read_bytes()

        with (patch.object(release, "fetch_default_branch", return_value="HEAD"),
              patch.object(release, "release_list", return_value=releases),
              patch.object(release, "gh_release", side_effect=exchange),
              patch.object(release, "urlopen") as urlopen):
            urlopen.side_effect = lambda url, timeout: BytesIO(b"stale")
            with self.assertRaisesRegex(ValueError, "Public feed differs"):
                release.feeds()
            self.assertEqual(deleted, [])
            urlopen.side_effect = lambda url, timeout: BytesIO(uploaded[url.split("/")[-1]])
            release.feeds()
        self.assertEqual(deleted, tags[3:])
        self.assertEqual([entry["tag"] for entry in json.loads(uploaded[release.HISTORY_FILE])], tags)

    def test_keeps_the_newest_three_official_versions_nightlies_and_current_patches(self):
        rows = [[f"{n:040x}"] for n in range(9, 0, -1)]
        nightlies = [f"fork-nightly-{n:040x}" for n in range(1, 6)]
        patches = [f"fork-runtime-{n:040x}" for n in (2, 6, 7, 8, 9)]
        stable = [f"fork-v{v}" for v in ("0.9.0", "1.0.0-rc.10", "1.0.0-rc.9", "1.0.0", "1.0.0-alpha.1")]
        side = f"fork-nightly-{99:040x}"
        available = dict.fromkeys([*nightlies, *patches, *stable, side, release.FEED, "desktop-abc", "fork-vendor"])
        self.assertEqual(set(release.outdated(rows, available)),
                         {*nightlies[:2], *patches[:2], "fork-v0.9.0", "fork-v1.0.0-alpha.1", side})
        # A nightly outside the branch history is still the feed's payload until a newer one replaces it.
        self.assertEqual(release.outdated(rows, [side]), [])
        with patch.object(release, "gh_release") as gh:
            release.prune(["fork-v0.9.0", side])
        self.assertEqual([call.args for call in gh.call_args_list],
                         [("delete", "fork-v0.9.0", "--yes"), ("delete", side, "--yes", "--cleanup-tag")])

    def test_deleted_official_versions_are_not_rebuilt(self):
        planned = [{"tag": f"fork-v1.0.{n}", "channel": "stable", "version": f"1.0.{n}", "commit": str(n)} for n in range(6)]
        tags = {item["tag"]: item["commit"] for item in planned[:5]}
        releases = {f"fork-v1.0.{n}": {"draft": False} for n in (2, 3, 4)}
        self.assertEqual(release.unpublished(planned, tags, releases), [planned[5]])
        releases["fork-v1.0.5"] = {"draft": True}
        self.assertEqual(release.unpublished(planned, tags, releases), [planned[5]])
        # A public version that upstream withdrew still counts, as it does when releases are deleted.
        self.assertEqual(release.unpublished(planned[:2], tags, releases), [])

    def test_titles_show_the_official_or_the_fork_version(self):
        titles = [release.release_title({"tag": tag, "channel": channel, "version": version}) for tag, channel, version in (
            ("fork-v1.0.0-rc.4", "stable", "1.0.0-rc.4"), ("fork-nightly-a", "nightly", "1.0.0-rc.4.12"),
            ("fork-runtime-a", "nightly", "1.0.0-rc.4.13"))]
        self.assertEqual(titles, ["v1.0.0-rc.4", "Nightly 1.0.0-rc.4.12", "Hot update 1.0.0-rc.4.13"])

    def prepare_patch(self):
        rows = release.history("HEAD")
        captured = [(self.next, self.new_master), (self.tip, self.new_master)]
        item = self.select(sync=self.tip, upstream=self.new_master)[0]
        old = self.select(sync=self.next, upstream=self.new_master)[0]
        directory, signed, digests = self.package_downloads()
        self.write_runtime(directory, old["version"])
        digests = self.write_updates(directory, signed, old["version"], desktopHandoff=1, desktopHandoffFormats={"protocol": 1})
        base = release.assemble_distribution(old, directory, signed, digests)
        shutil.rmtree(directory)
        directory.mkdir()
        self.write_runtime(directory, item["version"])
        patch_tag = f"fork-runtime-{self.tip}"
        draft, gh, api = self.mock_draft({**item, "tag": patch_tag}, "")
        releases = release.release_list.return_value
        releases[base["tag"]] = {"draft": False, "published_at": "2026-12-01",
                                  "assets": [*base["assets"], {"name": "fork-release.json"}]}
        upload = gh.side_effect

        def exchange(command, tag, *args):
            if command == "download" and tag == base["tag"]:
                return json.dumps(base)
            return upload(command, tag, *args)

        gh.side_effect = exchange
        self.enterContext(patch.object(release, "fork_history", return_value=(rows, captured, {})))
        self.enterContext(patch.object(release, "history", return_value=rows))
        self.enterContext(patch.object(release, "current_head", return_value=True))
        return item, base, draft, api

    def test_patch_only_publishes_three_runtime_pairs_and_reconciliation_keeps_installer_metadata(self):
        item, base, draft, api = self.prepare_patch()
        self.assertFalse(release.publish_runtime(item))
        self.assertIn("draft=false", api.call_args.args)
        manifest = json.loads(Path("fork-dist/fork-release.json").read_text())
        self.assertEqual(manifest["tag"], f"fork-runtime-{self.tip}")
        self.assertEqual({a["name"] for a in draft["assets"]},
                         release.runtime_assets() | {"SHA256SUMS", "fork-release.json"})
        self.assertTrue(all(set(release.HANDOFF_FIELDS).isdisjoint(a) for a in manifest["assets"]))
        draft.update(draft=False, published_at="2026-12-02")
        self.assertFalse(release.publish_runtime(item))
        api.assert_called_once()
        self.assertFalse(release.unpublished([item], {manifest["tag"]: self.tip}, release.release_list.return_value))

        published = release.release_list.return_value
        published[release.FEED] = {"draft": False, "assets": []}
        uploaded = {}
        manifests = {base["tag"]: base, manifest["tag"]: manifest}

        def reconcile(command, tag, *args):
            if command == "download":
                return json.dumps(manifests[tag])
            self.assertEqual((command, tag), ("upload", release.FEED))
            for path in map(Path, args[:-1]):
                uploaded[path.name] = path.read_bytes()

        release.gh_release.side_effect = reconcile
        with patch.object(release, "urlopen") as urlopen:
            urlopen.side_effect = lambda url, timeout: BytesIO(uploaded[url.split("/")[-1]])
            release.feeds()
        files = {name: json.loads(data) for name, data in uploaded.items()}
        self.assertEqual([entry["version"] for entry in files.pop(release.HISTORY_FILE)], [base["version"]])
        for target, _, suffix in release.FEED_PAYLOADS:
            offer = files["nightly" + suffix + ".yml"].pop("runtimePatch")
            index, = (a for a in manifest["assets"] if a["name"] == runtime_pack.index_name(target))
            self.assertEqual(offer, {"version": item["version"], "url": index["url"], "size": index["size"],
                                     "sha512": index["sha512"], "compatibleFrom": [base["version"]]})
            # 补丁没有安装包，声明仍描述基座的安装包。
            self.assertEqual(files["nightly" + suffix + ".yml"]["desktopHandoffFormats"], {"protocol": 1})
        self.assertEqual(files, release.update_files(base))
        stable = {**base, "channel": "stable"}
        self.assertEqual(release.update_files(stable, (), manifest), release.update_files(stable))

    def test_any_changed_shell_or_missing_base_routes_to_full_without_publishing(self):
        item, base, _, api = self.prepare_patch()
        for target in release.DESKTOP:
            with self.subTest(target=target):
                self.write_runtime(Path("fork-dist"), item["version"], {target: "9" * 64})
                self.assertTrue(release.publish_runtime(item))
        self.write_runtime(Path("fork-dist"), item["version"])
        base["runtime"] = {}
        self.assertTrue(release.publish_runtime(item))
        release.release_list.return_value[base["tag"]]["draft"] = True
        self.assertTrue(release.publish_runtime(item))
        api.assert_not_called()

    def test_old_base_without_a_manifest_or_an_installer_needs_a_full_release(self):
        item, base, _, api = self.prepare_patch()
        published = release.release_list.return_value[base["tag"]]
        assets = published["assets"]
        for missing in ("fork-release.json", release.APPIMAGE):
            with self.subTest(missing=missing):
                published["assets"] = [a for a in assets if a["name"] != missing]
                self.assertTrue(release.publish_runtime(item))
        api.assert_not_called()

    def test_first_build_rejects_corrupt_runtime_files_before_the_full_release(self):
        item, base, _, api = self.prepare_patch()
        del release.release_list.return_value[base["tag"]]
        (Path("fork-dist") / runtime_pack.pack_name("linux-x64")).write_bytes(b"wrong")
        with self.assertRaisesRegex(ValueError, "runtime pack"):
            release.publish_runtime(item)
        api.assert_not_called()

    def test_corrupt_patch_aborts_and_head_change_during_upload_leaves_a_private_draft(self):
        item, _, draft, api = self.prepare_patch()
        (Path("fork-dist") / runtime_pack.pack_name("linux-x64")).write_bytes(b"wrong")
        with self.assertRaisesRegex(ValueError, "runtime pack"):
            release.publish_runtime(item)
        self.write_runtime(Path("fork-dist"), item["version"])
        release.current_head.side_effect = lambda commit: not draft["assets"]
        self.assertFalse(release.publish_runtime(item))
        self.assertTrue(draft["assets"])
        api.assert_not_called()

    def test_newer_full_nightly_supersedes_earlier_patches_and_side_branches(self):
        latest = f"fork-nightly-{self.next}"
        patch_tag = f"fork-runtime-{self.tip}"
        available = {latest, patch_tag, f"fork-runtime-{self.rc}", f"fork-runtime-{self.repair}"}
        self.assertEqual(release.nightly_line(release.history("HEAD"), available), (latest, [patch_tag]))

    def test_rejects_incomplete_packages(self):
        directory, signed_dir, digests = self.package_downloads()
        item, = self.select()
        cli = directory / "dsh-cli-win-x64.zip"
        cli.unlink()
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            release.assemble_distribution(item, directory, signed_dir, digests)

    def mock_draft(self, item, body):
        tag = item["tag"]
        draft = {"id": 123, "draft": True, "assets": [], "body": body}

        def upload(command, release_tag, *files):
            self.assertEqual((command, release_tag, files[-1]), ("upload", tag, "--clobber"))
            draft["assets"] = [{"name": Path(name).name, "digest": "sha256:" + hashlib.sha256(
                Path(name).read_bytes()).hexdigest()} for name in files[:-1]]

        self.enterContext(patch.object(release, "fetch_default_branch", return_value="HEAD"))
        self.enterContext(patch.object(release, "inventory", return_value=([item], [item])))
        self.enterContext(patch.object(release, "remote_tags", return_value={tag: item["commit"]}))
        self.enterContext(patch.object(release, "release_list", return_value={tag: draft}))
        gh = self.enterContext(patch.object(release, "gh_release", side_effect=upload))
        api = self.enterContext(patch.object(release, "output"))
        return draft, gh, api

    def test_publish_requires_draft_digests_before_exposing_release(self):
        item, = self.select()
        assets, signed_dir, digests = self.package_downloads()
        _, gh, api = self.mock_draft(item, "Release notes from the maintainer.")
        upload = gh.side_effect
        gh.side_effect = None
        with self.assertRaisesRegex(ValueError, "Uploaded draft"):
            release.publish(item, signed_dir, digests)
        api.assert_not_called()
        (assets / "SHA256SUMS").unlink()
        (assets / "fork-release.json").unlink()
        gh.side_effect = upload
        release.publish(item, signed_dir, digests)
        manifest = json.loads((assets / "fork-release.json").read_text())
        checksums = (assets / "SHA256SUMS").read_text().splitlines()
        for path in signed_dir.iterdir():
            asset, = (a for a in manifest["assets"] if a["name"] == path.name)
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            self.assertEqual(asset["sha256"], digest)
            self.assertIn(f"{digest}  {path.name}", checksums)
        command, = api.call_args_list
        self.assertIn(f"repos/{release.FORK}/releases/123", command.args)
        self.assertIn("prerelease=false", command.args)
        self.assertIn("make_latest=legacy", command.args)
        self.assertIn("draft=false", command.args)
        self.assertFalse(any(arg.startswith("body=") for arg in command.args))

    def test_signed_files_must_come_from_the_separate_verified_download(self):
        item, = self.select()
        assets, signed_dir, digests = self.package_downloads()
        _, gh, api = self.mock_draft(item, "")
        for source in (signed_dir.relative_to(Path.cwd()), assets.resolve() / "nested"):
            with self.subTest(source=source), self.assertRaisesRegex(ValueError, "absolute path outside fork-dist"):
                release.publish(item, source, digests)
        for path in sorted(signed_dir.iterdir()):
            with self.subTest(name=path.name):
                destination = assets / path.name
                content = path.read_bytes()
                destination.write_bytes(content)
                with self.assertRaisesRegex(ValueError, "already contains"):
                    release.publish(item, signed_dir, digests)
                destination.unlink()
                path.unlink()
                with self.assertRaisesRegex(ValueError, "artifact contents"):
                    release.publish(item, signed_dir, digests)
                path.symlink_to((assets / "dsh-cli-win-x64.zip").resolve())
                with self.assertRaisesRegex(ValueError, "regular file"):
                    release.publish(item, signed_dir, digests)
                path.unlink()
                path.write_bytes(content)
                with self.assertRaisesRegex(ValueError, "SHA-256"):
                    release.publish(item, signed_dir, {k: v for k, v in digests.items() if k != path.name})
                path.write_bytes(b"altered in transit")
                with self.assertRaisesRegex(ValueError, "SHA-256"):
                    release.publish(item, signed_dir, digests)
                path.write_bytes(content)
        self.assertFalse((assets / "fork-release.json").exists())
        gh.assert_not_called()
        api.assert_not_called()

    def test_publish_uses_sync_token_only_to_create_historical_tag(self):
        item, = self.select()
        _, signed_dir, digests = self.package_downloads()
        _, _, api = self.mock_draft(item, "")
        tag, commit = item["tag"], item["commit"]
        release.remote_tags.side_effect = ({}, {tag: commit})
        release.publish(item, signed_dir, digests, tag_token="fixture-sync-token")
        create, publish = api.call_args_list
        self.assertEqual(create.args, ("gh", "api", "-X", "POST", f"repos/{release.FORK}/git/refs",
                                       "-f", f"ref=refs/tags/{tag}", "-f", f"sha={commit}"))
        self.assertEqual(create.kwargs["env"]["GH_TOKEN"], "fixture-sync-token")
        self.assertEqual(publish.kwargs, {})

    def test_publish_repairs_generated_signing_note_on_private_draft(self):
        item, = self.select()
        _, signed_dir, digests = self.package_downloads()
        legacy = "Packages are unsigned. macOS uses an ad-hoc signature and requires manual installation."
        current = "The macOS DMG is signed by WWW LTD and notarized by Apple. Windows and Linux installers are unsigned."
        body = f"Maintainer introduction.\n\n{legacy}\n\n## Known issues\nCustom details.\n"
        _, _, api = self.mock_draft(item, body)
        release.publish(item, signed_dir, digests)
        repair, publish = api.call_args_list
        self.assertEqual(repair.args, ("gh", "api", "-X", "PATCH", f"repos/{release.FORK}/releases/123",
                                       "-f", "body=" + body.replace(legacy, current)))
        self.assertIn("draft=false", publish.args)

    def test_publish_leaves_a_release_that_became_public_untouched(self):
        item, = self.select()
        _, signed_dir, digests = self.package_downloads()
        draft, gh, api = self.mock_draft(item, "")
        draft["draft"] = False
        with self.assertRaisesRegex(ValueError, "already public"):
            release.publish(item, signed_dir, digests)
        gh.assert_not_called()
        api.assert_not_called()

    def test_stable_artifact_download_excludes_release_candidate(self):
        workflow = (Path(__file__).resolve().parents[1] / "workflows/fork-build-release.yml").read_text()
        tag = "${{ fromJSON(inputs.release).tag }}"
        pattern, = [line.split("pattern:", 1)[1].strip() for line in workflow.splitlines()
                    if "pattern:" in line and tag in line]
        names = {line.split("name:", 1)[1].strip() for line in workflow.splitlines()
                 if line.lstrip().startswith("name:") and tag in line}
        general = {name for name in names if "${{ matrix.product }}" in name or name.endswith("__runtime-mac-arm64")}
        self.assertEqual(len(general), 2)
        glob = pattern.replace(tag, "fork-v1.2.0")
        for name in names:
            with self.subTest(name=name):
                self.assertEqual(fnmatchcase(name.replace(tag, "fork-v1.2.0"), glob), name in general)
                self.assertFalse(fnmatchcase(name.replace(tag, "fork-v1.2.0-rc.4"), glob))

    def test_release_order(self):
        versions = ["1.0.0", "1.1.0-rc.2", "1.1.0-rc.10", "1.1.0", "1.10.0"]
        self.assertEqual(sorted(reversed(versions), key=release.version_key), versions)
