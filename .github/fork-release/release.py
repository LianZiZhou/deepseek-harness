"""Select exact fork checkpoints, publish immutable build sets and reconcile updater feeds."""

import base64
from functools import cache
import hashlib
from itertools import groupby
import json
import os
from pathlib import Path
from urllib.request import urlopen
import re
import subprocess
import sys
import tempfile
import zlib

import runtime_pack

FORK = "LianZiZhou/deepseek-harness"
UPSTREAM = "deepseek-ai/deepseek-harness"
FEED = "fork-feed"
RELEASE_WORKFLOW = "fork-desktop-release.yml"
# The run-name of release runs without a nightly.
RECONCILIATION_TITLE = "Fork release reconciliation"
BASE_URL = f"https://github.com/{FORK}/releases/download"
SHA = re.compile(r"[0-9a-f]{40}")
VERSION = re.compile(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?", re.ASCII)
DESKTOP = {"linux-x64": "AppImage", "win-x64": "exe", "mac-arm64": "dmg"}
MAC_ZIP = "dsh-desktop-mac-arm64.zip"
APPIMAGE = "dsh-desktop-linux-x64.AppImage"
# 构建或签名任务为更新文件核对过的元数据；支持工作交接的构建会在其中声明格式。
UPDATES = {target: f"dsh-desktop-{target}-update.json" for target in DESKTOP}
MAC_UPDATE = UPDATES["mac-arm64"]
SIGNED_MAC = {"dsh-desktop-mac-arm64.dmg", MAC_ZIP, MAC_ZIP + ".blockmap", MAC_UPDATE}
HANDOFF_FIELDS = ("desktopHandoff", "desktopHandoffFormats")
CLI = {"linux-x64": "tar.gz", "win-x64": "zip", "mac-arm64": "tar.gz"}
# Update feed per Desktop target, and the installer the feed points to.
FEED_PAYLOADS = (("win-x64", "dsh-desktop-win-x64.exe", ""), ("linux-x64", APPIMAGE, "-linux"), ("mac-arm64", MAC_ZIP, "-mac"))
# Published manifests read when listing the versions whose shell can apply a new runtime pack.
RUNTIME_HISTORY = 30
# Feed asset that keeps the version and shell keys of builds whose releases were deleted.
HISTORY_FILE = "runtime-history.json"
# Public releases kept for each of the official versions, the nightlies and the runtime patches.
KEEP_RELEASES = 3
SIGNING_NOTE = "The macOS DMG is signed by WWW LTD and notarized by Apple. Windows and Linux installers are unsigned."
OLD_SIGNING_NOTE = "Packages are unsigned. macOS uses an ad-hoc signature and requires manual installation."


def output(*args, env=None):
    return subprocess.check_output(args, text=True, env=env).strip()


def release_list(repository):
    """Read every release, including recoverable drafts when using the fork token."""
    pages = json.loads(output("gh", "api", "--paginate", "--slurp",
                              f"repos/{repository}/releases?per_page=100"))
    return {r["tag_name"]: r for page in pages for r in page}


def remote_tags(repository, pattern):
    refs = output("git", "ls-remote", "--tags", f"https://github.com/{repository}.git",
                  f"refs/tags/{pattern}", f"refs/tags/{pattern}^{{}}")
    objects = {}
    peeled = {}
    for line in refs.splitlines():
        sha, ref = line.split()
        tag = ref.removeprefix("refs/tags/")
        if tag.endswith("^{}"):
            peeled[tag[:-3]] = sha
        else:
            objects[tag] = sha
    return objects | peeled


def version_key(version):
    match = VERSION.fullmatch(version)
    if not match:
        raise ValueError(f"Invalid product version {version!r}")
    major, minor, patch, suffix = match.groups()
    parts = suffix.split(".") if suffix else []
    if any(p.isdigit() and len(p) > 1 and p[0] == "0" for p in parts):
        raise ValueError(f"Invalid prerelease number in {version}")
    return (int(major), int(minor), int(patch), not suffix,
            tuple((0, int(p)) if p.isdigit() else (1, p) for p in parts))


def history(ref):
    """Read physical parent IDs; git rev-list --first-parent --parents can simplify ancestry."""
    return [line.split() for line in output("git", "log", "--first-parent", "--format=%H %P", ref).splitlines()]


@cache
def product_at(commit):
    return json.loads(output("git", "show", f"{commit}:apps/desktop/package.json"))["version"]


def product_versions(commits):
    """Map each commit to its Desktop version, reading every distinct file once."""
    commits = list(dict.fromkeys(commits))
    files = output("git", "rev-parse", *(f"{commit}:apps/desktop/package.json" for commit in commits)).splitlines()
    distinct = sorted(set(files))
    if subprocess.run(["git", "config", "--get", "remote.origin.promisor"], stdout=subprocess.DEVNULL).returncode == 0:
        # A checkout without file contents would otherwise request each file from GitHub on its own.
        output("git", "-c", "fetch.negotiationAlgorithm=noop", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head",
               "--filter=blob:none", "origin", *distinct)
    versions = {file: json.loads(output("git", "cat-file", "blob", file))["version"] for file in distinct}
    return {commit: versions[file] for commit, file in zip(commits, files)}


def merged_upstream(before, fork, master):
    """Return the newest upstream master commit that a pull request merge added to the fork, if any."""
    commits = output("git", "rev-list", "--topo-order", f"{before}..{fork}").splitlines()
    return next((commit for commit in commits if commit in master), None)


def checkpoints(rows, master, activation):
    """Start capturing at CI3 installation, including a separate setup commit atop a manual sync."""
    latest = None
    captured = []
    active = False
    for row in reversed(rows):
        fork = row[0]
        if len(row) == 3 and fork not in master:
            latest = row[2] if row[2] in master else merged_upstream(row[1], fork, master) or latest
        active = active or fork == activation
        if active and latest:
            captured.append((fork, latest))
    return captured


def first_containing(masters):
    """Map every commit reachable from the masters to the position of the first master that contains it.

    Each master must equal or descend from the one before it.
    """
    parents = {commit: rest for commit, *rest in
               map(str.split, output("git", "log", "--format=%H %P", masters[-1]).splitlines())}
    positions = {}
    for position, master in enumerate(masters):
        pending = [master]
        while pending:
            commit = pending.pop()
            if commit not in positions:
                positions[commit] = position
                pending += parents[commit]
    return positions


def first_matching_sync(candidates, versions, version):
    """Return the CI3 activation or sync commit on which both product versions first matched."""
    for master, group in groupby(candidates, key=lambda pair: pair[1]):
        fork, _ = next(group)
        if versions[master] == version and versions[fork] == version:
            return fork, master
    return None


def select(rows, captured, tags, publications, pins, sync="", upstream=""):
    planned = []
    if sync or upstream:
        if not SHA.fullmatch(sync) or not SHA.fullmatch(upstream):
            raise ValueError("A successful sync must supply both full SHAs")
        position = next((i for i, row in enumerate(rows) if row[0] == sync), None)
        if position is None:
            raise ValueError("Sync SHA is outside the default branch's first-parent history")
        integrated = dict(captured).get(sync)
        if upstream != integrated:
            raise ValueError("The supplied upstream SHA differs from the selected fork head's checkpoint")
        product = product_at(sync)
        version_key(product)
        prefix = product if "-" in product else product + "-test"
        planned.append(dict(tag=f"fork-nightly-{sync}", channel="nightly", prerelease=True,
                            version=f"{prefix}.{len(rows) - position}", commit=sync,
                            upstreamCommit=upstream, upstreamTag=None, upstreamTagCommit=None))

    if not captured or not publications:
        return planned
    versions = product_versions(commit for pair in captured for commit in pair)
    positions = first_containing([master for _, master in captured])
    for tag, publication in publications.items():
        if publication.get("draft") or not publication.get("published_at") or not tag.startswith("dsh-v"):
            continue
        version = tag[5:]
        if not VERSION.fullmatch(version):
            continue
        version_key(version)
        if tag not in tags:
            raise ValueError(f"Published upstream release {tag} has no tag ref")
        tag_commit = tags[tag]
        # A publication on a release branch can precede its merge into master.
        if tag_commit not in positions:
            continue
        fork_tag = f"fork-v{version}"
        candidates = captured[positions[tag_commit]:]
        for master, group in groupby(candidates, key=lambda pair: pair[1]):
            if versions[master] != version:
                continue
            eligible = [fork for fork, _ in group if versions[fork] == version]
            if not eligible:
                continue
            fork = pins.get(fork_tag, eligible[-1])
            if fork not in eligible:
                original = first_matching_sync(candidates, versions, version)
                if original is None or original[0] != fork:
                    raise ValueError(f"Existing fork release {fork_tag} points outside its eligible fork commits")
                fork, master = original
            planned.append(dict(tag=fork_tag, channel="stable", version=version, commit=fork,
                                prerelease=False,
                                upstreamCommit=master, upstreamTag=tag, upstreamTagCommit=tag_commit))
            break
        else:
            if fork_tag in pins:
                raise ValueError(f"Existing fork release {fork_tag} has no eligible fork commit")
    return planned


def fork_history(ref):
    """Fetch upstream master and release tags; return the ref's first-parent rows, checkpoints and peeled tags."""
    # Fetch published tag objects too: future releases need not have reached master or the fork yet.
    output("git", "fetch", "--no-tags", f"https://github.com/{UPSTREAM}.git",
           "+refs/heads/master:refs/ci3/master", "+refs/tags/dsh-v*:refs/ci3/publications/dsh-v*")
    master = set(output("git", "rev-list", "--first-parent", "refs/ci3/master").splitlines())
    # The last field is the tagged commit of an annotated tag; a lightweight tag has only its own commit.
    refs = output("git", "for-each-ref", "--format=%(refname:strip=3) %(objectname) %(*objectname)", "refs/ci3/publications")
    tags = {tag: commits[-1] for tag, *commits in map(str.split, refs.splitlines())}
    rows = history(ref)
    added = output("git", "log", "--first-parent", "--format=%H", "--diff-filter=A", ref, "--",
                   ".github/fork-release/release.py").splitlines()
    if not added:
        raise ValueError("CI3 installation commit is missing from the selected branch")
    return rows, checkpoints(rows, master, added[-1]), tags


def integrated(ref):
    """Return the upstream master commit integrated by the newest checkpoint at or before the ref's commit."""
    rows, captured, _ = fork_history(ref)
    upstream = dict(captured).get(rows[0][0])
    if upstream is None:
        raise ValueError("The fork commit precedes CI3 installation or every upstream checkpoint")
    return upstream


def inventory(ref, sync="", upstream=""):
    rows, captured, tags = fork_history(ref)
    fork_tags = remote_tags(FORK, "fork-*")
    releases = release_list(FORK)
    pins = dict(fork_tags)
    for tag, release in releases.items():
        if tag.startswith("fork-v") and tag not in pins:
            target = release.get("target_commitish", "")
            if not release["draft"] or not SHA.fullmatch(target):
                raise ValueError(f"Fork release {tag} has no pinned commit")
            pins[tag] = target
    planned = select(rows, captured, tags, release_list(UPSTREAM), pins, sync, upstream)
    return planned, unpublished(planned, fork_tags, releases)


def newest_stable(tags):
    """Return the official-version tags whose releases stay public, highest version first."""
    stable = {tag for tag in tags if tag.startswith("fork-v") and VERSION.fullmatch(tag[6:])}
    return sorted(stable, key=lambda tag: version_key(tag[6:]), reverse=True)[:KEEP_RELEASES]


def unpublished(planned, tags, releases):
    pending = []
    # Without this limit, every reconciliation would rebuild the versions whose releases were deleted.
    stable = newest_stable({item["tag"] for item in planned} | {tag for tag, r in releases.items() if not r["draft"]})
    for item in planned:
        tag = item["tag"]
        if item["channel"] == "stable" and tag not in stable:
            continue
        if item["channel"] == "nightly":
            patch_tag = f"fork-runtime-{item['commit']}"
            if patch_tag in releases and not releases[patch_tag]["draft"]:
                if tags.get(patch_tag) != item["commit"]:
                    raise ValueError(f"Published patch {patch_tag} has no matching tag")
                continue
        if tag in tags and tags[tag] != item["commit"]:
            raise ValueError(f"Existing fork tag {tag} points at a different commit")
        if tag not in releases or releases[tag]["draft"]:
            pending.append(item)
        elif tag not in tags:
            raise ValueError(f"Published fork release {tag} has lost its tag")
    return pending


def unclaimed(items, before=None):
    """Drop the items that another active reconciliation run builds or is about to plan.

    A planning run passes its own ID as `before`, so of two simultaneous runs only the older one builds.
    """
    runs = json.loads(output("gh", "api", f"repos/{FORK}/actions/workflows/{RELEASE_WORKFLOW}/runs?per_page=50"))
    for run in runs["workflow_runs"]:
        if (run["status"] == "completed" or run["display_title"] != RECONCILIATION_TITLE
                or before is not None and run["id"] >= before):
            continue
        jobs = json.loads(output("gh", "api", f"repos/{FORK}/actions/runs/{run['id']}/jobs?per_page=100"))["jobs"]
        if not any(job["name"] == "plan" and job["status"] == "completed" for job in jobs):
            return []
        items = [item for item in items if not any(job["name"].startswith(f"build ({item['tag']},") for job in jobs)]
    return items


def unreleasable(planned, publications, releases):
    """Return published upstream versions above every fork release that no fork commit can build, newest first."""
    known = {item["tag"] for item in planned} | {tag for tag, r in releases.items() if not r["draft"]}
    highest = max((version_key(tag[6:]) for tag in newest_stable(known)), default=None)
    versions = [tag[5:] for tag, r in publications.items() if tag.startswith("dsh-v") and VERSION.fullmatch(tag[5:])
                and r.get("published_at") and not r.get("draft")]
    return sorted((v for v in versions if highest is None or version_key(v) > highest), key=version_key, reverse=True)


def discover():
    """Start the missing official releases after an upstream sync and report the versions that cannot be built."""
    planned, pending = inventory(fetch_default_branch())
    lines = [f"- Upstream {version} is published, but no fork commit integrates its tag at that version."
             for version in unreleasable(planned, release_list(UPSTREAM), release_list(FORK))]
    for line in lines:
        print(f"::warning title=Upstream release not published::{line[2:]}")
    missing = unclaimed(pending)
    if missing:
        output("gh", "workflow", "run", RELEASE_WORKFLOW, "--repo", FORK, "--ref", os.environ["DEFAULT_BRANCH"])
        lines += [f"- Requested {item['tag']} from {item['commit']}." for item in missing]
    report = "\n".join(lines or ["- Every official version that can be released is published or being built."])
    print(report)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as stream:
        print("## Official releases\n\n" + report, file=stream)


def nightly_published(sha, releases):
    return any(tag in releases and not releases[tag]["draft"]
               for tag in (f"fork-nightly-{sha}", f"fork-runtime-{sha}"))


def runtime_assets():
    return {name for target in DESKTOP for name in (runtime_pack.pack_name(target), runtime_pack.index_name(target))}


def asset_names():
    return {f"dsh-{product}-{target}.{ext}" for product, formats in (("desktop", DESKTOP), ("cli", CLI))
            for target, ext in formats.items()} | set(UPDATES.values()) | SIGNED_MAC | runtime_assets()


def signing_digests(directory):
    """Record the SHA-256 of each file produced by the signing job."""
    digests = {}
    for name in sorted(SIGNED_MAC):
        with (directory / name).open("rb") as stream:
            digests[name] = hashlib.file_digest(stream, "sha256").hexdigest()
    return digests


def embedded_blockmap_size(path):
    """Return the byte length of the raw-deflate blockmap that electron-builder appends to an AppImage."""
    size = path.stat().st_size
    with path.open("rb") as stream:
        stream.seek(size - 4)
        length = int.from_bytes(stream.read(4), "big")
        if not 0 < length < size - 4:
            raise ValueError(f"{path.name} has no embedded blockmap")
        stream.seek(size - 4 - length)
        try:
            blockmap = json.loads(zlib.decompress(stream.read(length), -zlib.MAX_WBITS))
        except (zlib.error, ValueError) as error:
            raise ValueError(f"{path.name} has an unreadable embedded blockmap") from error
    if not isinstance(blockmap, dict) or not isinstance(blockmap.get("files"), list):
        raise ValueError(f"{path.name} has an unreadable embedded blockmap")
    return length


def update_handoff(item, path, payload):
    """核对元数据描述的正是此更新文件，返回其中的交接字段；不支持交接的构建返回空字典。"""
    data = json.loads(path.read_bytes())
    files = data.get("files") if isinstance(data, dict) else None
    if (not isinstance(files, list) or len(files) != 1 or data.get("version") != item["version"]
            or files[0].get("size") != payload["size"] or files[0].get("sha512") != payload["sha512"]):
        raise ValueError(f"{path.name} does not describe this release's {payload['name']}")
    fields = {name: data[name] for name in HANDOFF_FIELDS if name in data}
    if not fields:
        return {}
    formats = fields.get("desktopHandoffFormats")
    if (type(fields.get("desktopHandoff")) is not int or fields["desktopHandoff"] != 1
            or not isinstance(formats, dict) or not formats
            or not all(type(value) is int and value > 0 for value in formats.values())):
        raise ValueError(f"{path.name} declares unknown handoff formats")
    return fields


def assemble_distribution(item, directory, signed_dir, signed_digests):
    """Hash the release files in place and verify every signed input before upload."""
    if not signed_dir.is_absolute() or signed_dir.resolve().is_relative_to(directory.resolve()):
        raise ValueError("FORK_SIGNED_DIR must be an absolute path outside fork-dist")
    if signed_dir.is_symlink() or {p.name for p in signed_dir.iterdir()} != SIGNED_MAC:
        raise ValueError("Unexpected signed macOS artifact contents")
    if not isinstance(signed_digests, dict) or signed_digests.keys() != SIGNED_MAC:
        raise ValueError("Expected the signing job's SHA-256 for each signed macOS file")
    paths = {p.name: p for p in directory.iterdir()}
    if paths.keys() & SIGNED_MAC:
        raise ValueError("General package download already contains signed macOS filenames")
    paths.update({name: signed_dir / name for name in SIGNED_MAC})
    required = asset_names()
    if not required <= paths.keys() or paths.keys() - required - {"dsh-desktop-win-x64.exe.blockmap"}:
        raise ValueError(f"Incomplete or unexpected distribution files: {sorted(paths.keys() ^ required)}")
    return distribution_manifest(item, paths, signed_digests)


def distribution_manifest(item, paths, signed_digests):
    assets = []
    for name, path in sorted(paths.items()):
        sha256, sha512 = hashlib.sha256(), hashlib.sha512()
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Expected a regular file: {name}")
        size = path.stat().st_size
        if not 0 < size < 2**31:
            raise ValueError(f"Invalid release asset size: {name}")
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                sha256.update(chunk)
                sha512.update(chunk)
        digest = sha256.hexdigest()
        if name in SIGNED_MAC and digest != signed_digests[name]:
            raise ValueError(f"{name} differs from the signing job's SHA-256")
        asset = dict(name=name, size=size, sha256=digest,
                     sha512=base64.b64encode(sha512.digest()).decode(),
                     url=f"{BASE_URL}/{item['tag']}/{name}")
        if name == APPIMAGE:
            # AppImageUpdater reads the new blockmap from this many bytes before the file's 4-byte length trailer.
            asset["blockMapSize"] = embedded_blockmap_size(path)
        assets.append(asset)
    for target, name, _ in FEED_PAYLOADS:
        if UPDATES[target] in paths:
            payload, = (a for a in assets if a["name"] == name)
            payload |= update_handoff(item, paths[UPDATES[target]], payload)
    return {"schemaVersion": 1, **item, "assets": assets, "runtime": runtime_keys(item, paths, assets)}


def runtime_keys(item, paths, assets):
    """Check each runtime index against its pack asset and return ``{target: shell key}``."""
    by_name = {a["name"]: a for a in assets}
    keys = {}
    for target in sorted(DESKTOP):
        index = json.loads(paths[runtime_pack.index_name(target)].read_bytes())
        pack = by_name[runtime_pack.pack_name(target)]
        platform, arch = target.split("-")
        platform = {"win": "win32", "mac": "darwin"}.get(platform, platform)
        if (index.get("schemaVersion") != runtime_pack.SCHEMA_VERSION or index.get("version") != item["version"]
                or index.get("target") != {"platform": platform, "arch": arch}
                or index.get("pack") != {"name": pack["name"], "bytes": pack["size"], "sha512": pack["sha512"]}
                or not isinstance(index.get("shellKey"), str) or not re.fullmatch(r"[0-9a-f]{64}", index["shellKey"])):
            raise ValueError(f"{runtime_pack.index_name(target)} does not describe this release's runtime pack")
        keys[target] = index["shellKey"]
    return keys


def gh_release(*args):
    return output("gh", "release", *args, "--repo", FORK)


def publish(item, signed_dir, signed_digests, tag_token=""):
    default = fetch_default_branch()
    nightly = item["channel"] == "nightly"
    planned, pending = inventory(default, item["commit"] if nightly else "", item["upstreamCommit"] if nightly else "")
    if item not in planned:
        raise ValueError("Fork checkpoint, upstream tag, or publication changed during the build")
    if item not in pending:
        return
    directory = Path("fork-dist")
    release = assemble_distribution(item, directory, signed_dir, signed_digests)
    upload_distribution(release, directory, tag_token, [signed_dir / name for name in SIGNED_MAC])


def release_title(release):
    """Name official builds after the official version, and nightlies after the fork's own version."""
    if release["channel"] == "stable":
        return f"v{release['version']}"
    kind = "Hot update" if release["tag"].startswith("fork-runtime-") else "Nightly"
    return f"{kind} {release['version']}"


def upload_distribution(release, directory, tag_token, signed=()):
    tag, commit = release["tag"], release["commit"]
    nightly = release["channel"] == "nightly"
    if nightly and not current_head(commit):
        return
    (directory / "fork-release.json").write_text(json.dumps(release, indent=2) + "\n")
    (directory / "SHA256SUMS").write_text("".join(f"{a['sha256']}  {a['name']}\n" for a in release["assets"]))
    if tag not in remote_tags(FORK, tag):
        tag_env = {**os.environ, "GH_TOKEN": tag_token} if tag_token else None
        output("gh", "api", "-X", "POST", f"repos/{FORK}/git/refs",
               "-f", f"ref=refs/tags/{tag}", "-f", f"sha={commit}", env=tag_env)
    if remote_tags(FORK, tag).get(tag) != commit:
        raise ValueError(f"Fork tag {tag} no longer points to {commit}")
    existing = release_list(FORK).get(tag)
    if existing is None:
        notes = f"Fork {commit}, upstream {release['upstreamCommit']}.\n\n"
        if tag.startswith("fork-runtime-"):
            notes += "Nightly Desktop runtime patch. Install the full nightly before applying runtime updates."
        else:
            notes += f"Download the Desktop installer or extract the CLI archive and run dsh (dsh.cmd on Windows). {SIGNING_NOTE}"
        gh_release("create", tag, "--verify-tag", "--draft", "--title", release_title(release), "--notes", notes)
    elif not existing["draft"]:
        raise ValueError(f"Fork release {tag} is already public")
    uploads = [*directory.iterdir(), *signed]
    gh_release("upload", tag, *map(str, sorted(uploads)), "--clobber")
    draft = release_list(FORK)[tag]
    expected = {a["name"]: "sha256:" + a["sha256"] for a in release["assets"]}
    for filename in ("fork-release.json", "SHA256SUMS"):
        expected[filename] = "sha256:" + hashlib.sha256((directory / filename).read_bytes()).hexdigest()
    observed = {a["name"]: a.get("digest") for a in draft["assets"]}
    if not draft["draft"] or observed != expected:
        raise ValueError(f"Uploaded draft {tag} differs from its verified distribution set")
    endpoint = f"repos/{FORK}/releases/{draft['id']}"
    body = draft.get("body") or ""
    if OLD_SIGNING_NOTE in body:
        output("gh", "api", "-X", "PATCH", endpoint, "-f", "body=" + body.replace(OLD_SIGNING_NOTE, SIGNING_NOTE, 1))
    if nightly and not current_head(commit):
        return
    output("gh", "api", "-X", "PATCH", endpoint,
           "-F", "draft=false", "-F", f"prerelease={str(release['prerelease']).lower()}",
           "-f", "make_latest=false" if release["prerelease"] else "make_latest=legacy")


def current_head(commit):
    branch = os.environ["DEFAULT_BRANCH"]
    head = output("gh", "api", f"repos/{FORK}/branches/{branch}", "--jq", ".commit.sha")
    if head != commit:
        print(f"Skipping superseded nightly {commit}; {branch} now points to {head}")
        return False
    return True


def nightly_line(rows, available):
    """按第一父链返回最新整包和它之后的补丁，排除分支外的发布。"""
    patches = []
    for commit, *_ in rows:
        full = f"fork-nightly-{commit}"
        if full in available:
            return full, patches
        patch = f"fork-runtime-{commit}"
        if patch in available:
            patches.append(patch)
    return None, []


def download_manifest(tag):
    data = json.loads(gh_release("download", tag, "-p", "fork-release.json", "-O", "-"))
    channel = "stable" if tag.startswith("fork-v") else "nightly"
    if data.get("tag") != tag or data.get("channel") != channel:
        raise ValueError(f"Unexpected manifest identity for {tag}")
    return data


def compatible_patch(base, patch):
    """三平台共享一个补丁版本。任一壳键变化、缺少安装包或版本倒退都需要整包。"""
    keys = base.get("runtime", {})
    return (base["channel"] == patch["channel"] == "nightly"
            and base["tag"] == f"fork-nightly-{base['commit']}"
            and patch["tag"] == f"fork-runtime-{patch['commit']}"
            and keys.keys() == DESKTOP.keys() and keys == patch["runtime"]
            and all(re.fullmatch(r"[0-9a-f]{64}", key) for key in keys.values())
            and {name for _, name, _ in FEED_PAYLOADS} <= {a["name"] for a in base["assets"]}
            and {a["name"] for a in patch["assets"]} == runtime_assets()
            and version_key(base["version"]) < version_key(patch["version"]))


def publish_runtime(item, tag_token=""):
    """仅在当前提交仍需完整安装包时返回 True；无效构建必须失败而不是触发整包。"""
    commit = item["commit"]
    if not current_head(commit):
        return False
    rows, captured, _ = fork_history(fetch_default_branch())
    if rows[0][0] != commit:
        return False
    if [item] != select(rows, captured, {}, {}, {}, commit, item["upstreamCommit"]):
        raise ValueError("Nightly version or checkpoint changed during the runtime build")
    releases = release_list(FORK)
    if nightly_published(commit, releases):
        return False
    available = {tag for tag, r in releases.items() if not r["draft"]}
    base, _ = nightly_line(rows, available)
    directory = Path("fork-dist")
    paths = {p.name: p for p in directory.iterdir()}
    if paths.keys() != runtime_assets():
        raise ValueError(f"Incomplete or unexpected runtime files: {sorted(paths.keys() ^ runtime_assets())}")
    patch = distribution_manifest({**item, "tag": f"fork-runtime-{commit}"}, paths, {})
    required = {"fork-release.json", *(name for _, name, _ in FEED_PAYLOADS)}
    if not base or not required.issubset(a["name"] for a in releases[base]["assets"]):
        return True
    if not compatible_patch(download_manifest(base), patch):
        return True
    upload_distribution(patch, directory, tag_token)
    return False


def update_files(release, history=(), patch=None):
    """整包决定安装包、CLI 和同壳历史版本；只有 nightly 平台元数据会附加已匹配的补丁。"""
    channel = release["channel"]
    files = {channel + ".json": release}
    names = {a["name"] for a in release["assets"]}
    runtime = release.get("runtime", {})
    for target, name, suffix in FEED_PAYLOADS:
        if name not in names:
            continue
        asset, = (a for a in release["assets"] if a["name"] == name)
        url = f"{BASE_URL}/{release['tag']}/{name}"
        entry = {"url": url, "size": asset["size"], "sha512": asset["sha512"]}
        if "blockMapSize" in asset:
            entry["blockMapSize"] = asset["blockMapSize"]
        feed = {"version": release["version"], "path": url, "sha512": asset["sha512"], "files": [entry]}
        feed |= {field: asset[field] for field in HANDOFF_FIELDS if field in asset}
        if target in runtime:
            index, = (a for a in release["assets"] if a["name"] == runtime_pack.index_name(target))
            compatible = sorted({old["version"] for old in history if old["version"] != release["version"]
                                 and old.get("runtime", {}).get(target) == runtime[target]}, key=version_key)
            if compatible:
                feed["runtime"] = {"url": f"{BASE_URL}/{release['tag']}/{index['name']}", "size": index["size"],
                                   "sha512": index["sha512"], "compatibleFrom": compatible}
            if patch is not None and channel == "nightly":
                index, = (a for a in patch["assets"] if a["name"] == runtime_pack.index_name(target))
                feed["runtimePatch"] = {"version": patch["version"],
                                        "url": f"{BASE_URL}/{patch['tag']}/{index['name']}",
                                        "size": index["size"], "sha512": index["sha512"],
                                        "compatibleFrom": [release["version"], *compatible]}
        files[channel + suffix + ".yml"] = feed
    return files


def runtime_history(available, recorded=()):
    """Return the shell keys of the most recently published fork builds, newest first.

    Recorded entries cover builds whose releases were deleted; other builds are read from their release manifests.
    """
    known = {entry["tag"]: entry for entry in recorded}
    published = {tag: entry["publishedAt"] for tag, entry in known.items()}
    published |= {tag: r["published_at"] or "" for tag, r in available.items() if tag.startswith(("fork-v", "fork-nightly-"))}
    entries = []
    for tag in sorted(published, key=published.get, reverse=True)[:RUNTIME_HISTORY]:
        if tag in known:
            entries.append(known[tag])
            continue
        try:
            data = json.loads(gh_release("download", tag, "-p", "fork-release.json", "-O", "-"))
        except subprocess.CalledProcessError:
            # Releases published before CI3 have no manifest and cannot offer a shell key.
            continue
        if data.get("tag") == tag and "runtime" in data:
            entries.append({"tag": tag, "version": data["version"], "publishedAt": published[tag], "runtime": data["runtime"]})
    return entries


def outdated(rows, available):
    """Return the public fork builds that the retention limit removes.

    Nightlies and patches count in first-parent order. Patches before the newest nightly are superseded by it.
    """
    stable = newest_stable(available)
    removed = [tag for tag in available if tag.startswith("fork-v") and VERSION.fullmatch(tag[6:]) and tag not in stable]
    nightly, patches = nightly_line(rows, available)
    if nightly:
        line = [tag for commit, *_ in rows if (tag := f"fork-nightly-{commit}") in available]
        kept = {*line[:KEEP_RELEASES], *patches[:KEEP_RELEASES]}
        removed += [tag for tag in available if tag.startswith(("fork-nightly-", "fork-runtime-")) and tag not in kept]
    return removed


def prune(tags):
    """Delete releases. Official-version tags stay because they record which commit was built."""
    for tag in tags:
        print(f"Deleting outdated release {tag}")
        gh_release("delete", tag, "--yes", *([] if tag.startswith("fork-v") else ["--cleanup-tag"]))


def fetch_default_branch():
    ref = f"refs/heads/{os.environ['DEFAULT_BRANCH']}"
    output("git", "fetch", "--no-tags", f"https://github.com/{FORK}.git", f"+{ref}:refs/ci3/default")
    return "refs/ci3/default"


def feeds():
    default = fetch_default_branch()
    releases = release_list(FORK)
    current = releases.get(FEED)
    available = {tag: r for tag, r in releases.items() if not r["draft"]}
    rows = history(default)
    selected = newest_stable(available)[:1]
    nightly, patches = nightly_line(rows, available)
    if nightly:
        selected.append(nightly)
    if not selected:
        return
    published = {a["name"]: a["digest"] for a in current["assets"]} if current else {}
    recorded = json.loads(gh_release("download", FEED, "-p", HISTORY_FILE, "-O", "-")) if HISTORY_FILE in published else []
    manifests = runtime_history(available, recorded)
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        files = {HISTORY_FILE: manifests}
        for tag in selected:
            data = download_manifest(tag)
            patch = None
            if tag == nightly:
                for candidate in patches:
                    manifest = download_manifest(candidate)
                    if compatible_patch(data, manifest):
                        patch = manifest
                        break
            files |= update_files(data, manifests, patch)
        changes = []
        for filename, content in files.items():
            path = directory / filename
            path.write_bytes((json.dumps(content, indent=2) + "\n").encode())
            if published.get(filename) != "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest():
                changes.append(str(path))
        if not current:
            gh_release("create", FEED, "--target", os.environ["GITHUB_SHA"], "--draft", "--prerelease",
                       "--title", "Fork update feeds", "--notes", "Desktop and CLI update metadata.")
        if changes:
            gh_release("upload", FEED, *changes, "--clobber")
        if not current or current["draft"]:
            gh_release("edit", FEED, "--draft=false", "--latest=false")
        for file in changes:
            path = Path(file)
            with urlopen(f"{BASE_URL}/{FEED}/{path.name}", timeout=30) as response:
                if response.read() != path.read_bytes():
                    raise ValueError(f"Public feed differs from the published manifest: {path.name}")
    # The verified feeds now point at retained releases and the history holds the shell keys of the deleted ones.
    prune(outdated(rows, available))


if __name__ == "__main__":
    if os.environ["GITHUB_REPOSITORY"].lower() != FORK.lower():
        sys.exit("CI3 runs only in the fork")
    mode, = sys.argv[1:]
    if mode == "plan":
        if (os.getenv("SYNC_SHA") or os.getenv("UPSTREAM_SHA")) and os.environ["GITHUB_ACTOR"] != "github-actions[bot]":
            sys.exit("Run Fork Release · nightly request to request a nightly. Manual release reconciliation takes no SHAs.")
        sync = os.getenv("SYNC_SHA", "")
        _, pending = inventory("HEAD", sync, os.getenv("UPSTREAM_SHA", ""))
        nightly = next((item for item in pending if item["channel"] == "nightly"), None)
        # Reconciliation runs build the official versions; a nightly run builds only its own commit.
        pending = [item for item in pending if item is nightly] if sync else unclaimed(pending, int(os.environ["GITHUB_RUN_ID"]))
        with open(os.environ["GITHUB_OUTPUT"], "a") as stream:
            print("releases=" + json.dumps(pending, separators=(",", ":")), file=stream)
            if nightly and current_head(sync):
                print("nightly=" + json.dumps(nightly, separators=(",", ":")), file=stream)
    elif mode == "discover":
        discover()
    elif mode == "signing-digests":
        print("sha256=" + json.dumps(signing_digests(Path("fork-dist")), separators=(",", ":")))
    elif mode == "publish":
        publish(json.loads(os.environ["FORK_RELEASE"]), Path(os.environ["FORK_SIGNED_DIR"]),
                json.loads(os.environ["FORK_SIGNED_SHA256"]), os.environ.pop("FORK_SYNC_TOKEN", ""))
    elif mode == "publish-runtime":
        if publish_runtime(json.loads(os.environ["FORK_RELEASE"]), os.environ.pop("FORK_SYNC_TOKEN", "")):
            with open(os.environ["GITHUB_OUTPUT"], "a") as stream:
                print("full=true", file=stream)
    elif mode == "feeds":
        feeds()
    else:
        sys.exit(f"Unknown mode {mode}")
