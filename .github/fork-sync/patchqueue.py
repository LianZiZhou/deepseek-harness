"""Split the fork's cumulative change into topic patches and replay them onto an upstream commit.

The fork's change is the tree difference between an integrated upstream commit (`--base`) and a
fork commit (`--head`). `topics.toml` assigns each changed path to one topic, to `generated`, or
to `lockfile`. Topic paths are disjoint, so each topic replays as an independent three-way merge
and a conflict belongs to exactly one topic. Generated paths and the lockfile keep the upstream
content during replay; the caller rebuilds them afterwards.

Only Git plumbing is used: no worktree, index or ref of the caller's checkout changes unless
`queue --update-ref` names a ref.
"""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import tomllib

MANIFEST = Path(__file__).with_name("topics.toml")
UPSTREAM = "https://github.com/deepseek-ai/deepseek-harness.git"


def git(*args, env=None, check=True, input=None):
    result = subprocess.run(["git", *args], text=True, input=input, env=env,
                            stdout=subprocess.PIPE, check=False)
    if check and result.returncode:
        raise subprocess.CalledProcessError(result.returncode, ["git", *args], result.stdout)
    return result


def expand_braces(pattern):
    match = re.search(r"\{([^{}]*)\}", pattern)
    if not match:
        return [pattern]
    head, tail = pattern[:match.start()], pattern[match.end():]
    return [p for alt in match.group(1).split(",") for p in expand_braces(head + alt + tail)]


def glob_regex(pattern):
    """Translate one brace-free glob to a regex anchored at the repository root."""
    out, i = [], 0
    while i < len(pattern):
        if pattern.startswith("**", i) and i + 2 == len(pattern):
            out.append(".*")
            i += 2
        elif pattern.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif pattern.startswith("/**", i) and i + 3 == len(pattern):
            out.append("/.*")
            i += 3
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("".join(out) + r"\Z")


class Matcher:
    def __init__(self, patterns):
        self.patterns = patterns
        self.regexes = [glob_regex(p) for pattern in patterns for p in expand_braces(pattern)]

    def __call__(self, path):
        return any(r.match(path) for r in self.regexes)


class Manifest:
    def __init__(self, path=None):
        data = tomllib.loads(Path(path or MANIFEST).read_text())
        self.generated = Matcher(data["generated"]["paths"])
        self.generated_commands = data["generated"].get("commands", [])
        self.pairing = data["generated"].get("pairing")
        self.pairing_unrecorded = Matcher(data["generated"].get("pairing_unrecorded", []))
        self.lockfile = Matcher(data["lockfile"]["paths"])
        self.lockfile_commands = data["lockfile"].get("commands", [])
        self.verify_commands = data.get("verify", {}).get("commands", [])
        self.topics = [(t["id"], t["title"], Matcher(t["paths"])) for t in data["topic"]]
        ids = [t[0] for t in self.topics]
        if len(set(ids)) != len(ids):
            raise SystemExit("topics.toml: duplicate topic id")

    def owner(self, path):
        if self.lockfile(path):
            return "lockfile"
        if self.generated(path):
            return "generated"
        for topic, _, matcher in self.topics:
            if matcher(path):
                return topic
        return None


class Unowned(Exception):
    """Changed paths that no topic, generated or lockfile glob claims."""

    def __init__(self, paths):
        self.paths = paths
        super().__init__("Paths claimed by no topic:\n  " + "\n  ".join(paths))


def changed_paths(base, head):
    out = git("diff", "--name-only", "--no-renames", "-z", base, head).stdout
    return [p for p in out.split("\0") if p]


def classify(manifest, base, head):
    owners, unowned = {}, []
    for path in changed_paths(base, head):
        owner = manifest.owner(path)
        if owner is None:
            unowned.append(path)
        else:
            owners.setdefault(owner, []).append(path)
    return owners, unowned


def integrated_upstream(head):
    """Fetch upstream master and return the newest upstream commit that `head` contains."""
    # A partial clone must fetch upstream with its own filter: Git rejects the objects it lacks otherwise.
    partial = git("config", "--get", "remote.origin.partialclonefilter", check=False).stdout.strip()
    git("fetch", "-q", "--no-tags", *([f"--filter={partial}"] if partial else []), UPSTREAM, "refs/heads/master")
    return git("merge-base", head, "FETCH_HEAD").stdout.strip()


def overlay_tree(base, head, paths):
    """Return the tree of `base` with `paths` taken from `head` (deleted where `head` lacks them)."""
    with tempfile.TemporaryDirectory() as tmp:
        env = {**os.environ, "GIT_INDEX_FILE": str(Path(tmp) / "index")}
        git("read-tree", base, env=env)
        present = {}
        for chunk in range(0, len(paths), 500):
            out = git("ls-tree", "-r", "-z", "--full-tree", head, "--", *paths[chunk:chunk + 500]).stdout
            for entry in filter(None, out.split("\0")):
                meta, path = entry.split("\t", 1)
                present[path] = meta
        lines = []
        for path in paths:
            if path in present:
                mode, _, sha = present[path].split()
                lines.append(f"{mode} {sha}\t{path}")
            else:
                lines.append(f"0 {'0' * 40}\t{path}")
        git("update-index", "-z", "--index-info", input="".join(l + "\0" for l in lines), env=env)
        return git("write-tree", env=env).stdout.strip()


def commit_tree(tree, parents, message):
    args = ["commit-tree", tree]
    for parent in parents:
        args += ["-p", parent]
    return git(*args, "-m", message).stdout.strip()


def conflicts_with(base, upstream, side):
    merged = git("merge-tree", "--write-tree", "--name-only", "--no-messages", "-z",
                 f"--merge-base={base}", upstream, side, check=False)
    if merged.returncode not in (0, 1):
        raise subprocess.CalledProcessError(merged.returncode, "git merge-tree", merged.stdout)
    tree, *paths = [p for p in merged.stdout.split("\0") if p]
    return tree, sorted(set(paths))


def first_conflict(base, onto, side):
    """Binary-search the first-parent upstream commit in base..onto that first conflicts with `side`.

    Topic paths are disjoint from every other topic, so the search needs no earlier topic.
    A conflict that appears and later disappears can make the result an upper bound.
    """
    commits = git("rev-list", "--first-parent", "--reverse", onto, f"^{base}").stdout.split()
    low, high = 0, len(commits) - 1
    while low < high:
        middle = (low + high) // 2
        if conflicts_with(base, commits[middle], side)[1]:
            high = middle
        else:
            low = middle + 1
    return commits[low] if commits else None


def replay(manifest, base, head, onto, blame=False):
    """Replay every topic of base..head onto `onto`; return the queue tip and per-topic results."""
    owners, unowned = classify(manifest, base, head)
    if unowned:
        raise Unowned(unowned)
    tip, results = git("rev-parse", f"{onto}^{{commit}}").stdout.strip(), []
    for topic, title, _ in manifest.topics:
        paths = owners.get(topic, [])
        if not paths:
            continue
        side = commit_tree(overlay_tree(base, head, paths), [base], f"fork({topic}) at base")
        tree, conflicts = conflicts_with(base, tip, side)
        message = (f"fork({topic}): {title}\n\nFork-Topic: {topic}\n"
                   + "".join(f"Fork-Conflict: {p}\n" for p in conflicts))
        tip = commit_tree(tree, [tip], message)
        result = {"topic": topic, "files": len(paths), "conflicts": conflicts, "commit": tip}
        if conflicts and blame:
            result["first_conflicting_upstream"] = first_conflict(base, onto, side)
        results.append(result)
    return tip, results, owners


class FinalizeError(Exception):
    """A rebuild step failed; `step` names the command and `output` holds the end of its log."""

    def __init__(self, step, output):
        self.step, self.output = step, output
        super().__init__(f"{step} failed")


def nul_paths(text):
    return [p for p in text.split("\0") if p]


def pair_anchors(cwd, paths, unrecorded=lambda _: False):
    """Return the English source of every bilingual Markdown pair among `paths`, except the
    sources that `unrecorded` matches, which keep no pairing record."""
    anchors = set()
    for path in paths:
        if path.endswith(".zh.md"):
            stem = path[:-len(".zh.md")]
        elif path.endswith(".i18n.yaml"):
            stem = path[:-len(".i18n.yaml")]
        elif path.endswith(".md"):
            stem = path[:-len(".md")]
        else:
            continue
        if unrecorded(f"{stem}.md"):
            continue
        if (Path(cwd) / f"{stem}.md").is_file() and (Path(cwd) / f"{stem}.zh.md").is_file():
            anchors.add(f"{stem}.md")
    return sorted(anchors)


def run_step(command, cwd, log):
    log(f"$ {' '.join(command)}")
    result = subprocess.run(command, cwd=cwd, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.returncode:
        raise FinalizeError(" ".join(command), result.stdout[-6000:])


def finalize(manifest, upstream, cwd=".", log=print):
    """Rebuild the derived paths of the checkout at `cwd` from `upstream`'s copies and stage the result.

    Generated paths and the lockfile are first reset to `upstream`, which also resolves their merge
    conflicts. If unmerged topic paths remain, they are returned and nothing is rebuilt; otherwise the
    lockfile, generator, pairing and verification commands run in that order and an empty list is
    returned. Raises FinalizeError when a command fails.
    """
    def run(*args, **kwargs):
        return git("-C", str(cwd), *args, **kwargs)

    unmerged = set(nul_paths(run("diff", "--name-only", "-z", "--diff-filter=U").stdout))
    changed = set(nul_paths(run("diff", "--name-only", "-z", "--no-renames", upstream).stdout))
    derived = sorted(p for p in changed | unmerged if manifest.owner(p) in ("generated", "lockfile"))
    present = set(nul_paths(run("ls-tree", "-r", "-z", "--name-only", upstream, "--", *derived).stdout)) \
        if derived else set()
    for path in derived:
        if path in present:
            run("checkout", upstream, "--", path)
        else:
            run("rm", "-q", "-f", "--ignore-unmatch", "--", path)
    remaining = sorted(p for p in unmerged if manifest.owner(p) not in ("generated", "lockfile"))
    if remaining:
        return remaining

    for command in manifest.lockfile_commands + manifest.generated_commands:
        run_step(command, cwd, log)
    run("add", "-A")
    if manifest.pairing:
        anchors = pair_anchors(cwd, nul_paths(run("diff", "--cached", "--name-only", "-z",
                                                  "--no-renames", upstream).stdout),
                               manifest.pairing_unrecorded)
        if anchors:
            run_step(manifest.pairing + anchors, cwd, log)
    for command in manifest.verify_commands:
        run_step(command, cwd, log)
    run("add", "-A")
    return []


def cmd_finalize(args, manifest):
    try:
        remaining = finalize(manifest, args.upstream, args.cwd)
    except FinalizeError as error:
        print(error.output, file=sys.stderr)
        print(f"{error.step} failed", file=sys.stderr)
        return 1
    if remaining:
        print("Resolve these topic paths, stage them and run finalize again:")
        for path in remaining:
            print(f"  {path}")
        return 1
    print("Derived files rebuilt and staged.")
    return 0


def cmd_classify(args, manifest):
    owners, unowned = classify(manifest, args.base or integrated_upstream(args.head), args.head)
    order = ["generated", "lockfile"] + [t[0] for t in manifest.topics]
    for owner in order:
        if owner in owners:
            print(f"{owner}\t{len(owners[owner])}")
            if args.verbose:
                for path in owners[owner]:
                    print(f"  {path}")
    for path in unowned:
        print(f"UNOWNED\t{path}")
    if unowned:
        print("Add the UNOWNED paths to a topic in .github/fork-sync/topics.toml.", file=sys.stderr)
    return 1 if unowned else 0


def cmd_export(args, manifest):
    owners, unowned = classify(manifest, args.base, args.head)
    if unowned:
        raise Unowned(unowned)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    series = []
    for index, (topic, title, _) in enumerate(t for t in manifest.topics if t[0] in owners):
        name = f"{index + 1:02d}-{topic}.patch"
        diff = git("diff", "--binary", "--full-index", "--no-renames", args.base, args.head,
                   "--", *owners[topic]).stdout
        (out / name).write_text(f"Subject: fork({topic}): {title}\n\n{diff}")
        series.append(name)
    (out / "series").write_text("".join(f"{name}\n" for name in series))
    print(f"Wrote {len(series)} topic patches to {out}")
    return 0


def cmd_queue(args, manifest):
    tip, results, owners = replay(manifest, args.base, args.head, args.onto, args.blame)
    if args.update_ref:
        git("update-ref", args.update_ref, tip)
    report = {"base": args.base, "head": args.head, "onto": args.onto, "tip": tip,
              "excluded": {k: len(owners.get(k, [])) for k in ("generated", "lockfile")},
              "topics": results}
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        for r in results:
            state = f"CONFLICT {len(r['conflicts'])}" if r["conflicts"] else "clean"
            first = r.get("first_conflicting_upstream")
            blame = f"  first at {git('log', '-1', '--format=%h %s', first).stdout.strip()}" if first else ""
            print(f"{r['topic']:<24} {r['files']:>4} files  {state}{blame}")
            for path in r["conflicts"]:
                print(f"    {path}")
        print(f"queue tip {tip}")
    return 1 if any(r["conflicts"] for r in results) else 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--manifest", default=MANIFEST)
    sub = parser.add_subparsers(dest="command", required=True)
    finalize_parser = sub.add_parser("finalize", help="rebuild generated files, lockfile and pairing records")
    finalize_parser.add_argument("--upstream", required=True, help="upstream commit being integrated")
    finalize_parser.add_argument("--cwd", default=".", help="checkout to rebuild (default: current)")
    for name in ("classify", "export", "queue"):
        p = sub.add_parser(name)
        local = name == "classify"
        p.add_argument("--base", required=not local, help="integrated upstream commit"
                       + (" (default: fetch upstream and use the merge base)" if local else ""))
        p.add_argument("--head", required=not local, default="HEAD", help="fork commit whose change is split")
        if local:
            p.add_argument("-v", "--verbose", action="store_true")
        if name == "export":
            p.add_argument("--out", required=True)
        if name == "queue":
            p.add_argument("--onto", required=True, help="upstream commit to replay onto")
            p.add_argument("--update-ref", help="ref that receives the queue tip")
            p.add_argument("--json", action="store_true")
            p.add_argument("--blame", action="store_true",
                           help="name the first upstream commit each conflicting topic conflicts with")
    args = parser.parse_args(argv)
    manifest = Manifest(args.manifest)
    try:
        return run_command(args, manifest)
    except Unowned as error:
        print(error, file=sys.stderr)
        return 1


def run_command(args, manifest):
    commands = {"classify": cmd_classify, "export": cmd_export, "queue": cmd_queue, "finalize": cmd_finalize}
    return commands[args.command](args, manifest)


if __name__ == "__main__":
    sys.exit(main())
