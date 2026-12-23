"""Replay the fork's topic patch queue onto the upstream master tip and publish one checkpoint."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

import patchqueue

UPSTREAM = "https://github.com/deepseek-ai/deepseek-harness.git"
TRAILER = "Fork-Upstream"
QUEUE_TRAILER = "Fork-Queue"
QUEUE_BRANCH = "fork-sync/patches"
# Fork release planning pairs checkpoints with the upstream product version recorded here.
VERSION_FILE = "apps/desktop/package.json"
# Issue markers sit on the first line of an issue body opened by this workflow.
LEGACY_MARKER = "<!-- fork-upstream-conflict "
TOPIC_MARKER = "<!-- fork-topic-conflict "
FINALIZE_MARKER = "<!-- fork-sync-finalize -->"
UNOWNED_MARKER = "<!-- fork-topics-unowned -->"
README = "blob/HEAD/.github/fork-sync/README.md"


def command(*args, **kwargs):
    return subprocess.run(args, check=True, text=True, **kwargs)


def git(*args):
    return command("git", *args, stdout=subprocess.PIPE).stdout.strip()


def ancestor(commit, tip):
    result = subprocess.run(["git", "merge-base", "--is-ancestor", commit, tip])
    if result.returncode not in (0, 1):
        result.check_returncode()
    return result.returncode == 0


class Blocked(Exception):
    """The upstream tip cannot be integrated without a fork-side repair."""

    def __init__(self, upstream, fork, message):
        self.upstream, self.fork = upstream, fork
        super().__init__(message)


class TopicConflict(Blocked):
    """One or more topic patches have unresolved paths at the upstream tip."""

    def __init__(self, upstream, fork, results):
        self.results = results
        super().__init__(upstream, fork, "Topic conflict at upstream commit " + upstream + ": "
                         + ", ".join(r["topic"] for r in results))


class FinalizeFailed(Blocked):
    """The queue applied cleanly but rebuilding or verifying derived files failed."""

    def __init__(self, upstream, fork, error):
        self.error = error
        super().__init__(upstream, fork, f"{error.step} failed at upstream commit {upstream}")


class UnownedPaths(Blocked):
    """The fork changes paths that topics.toml does not assign."""

    def __init__(self, upstream, fork, paths):
        self.paths = paths
        super().__init__(upstream, fork, f"{len(paths)} changed path(s) belong to no topic")


def build_tree(manifest, queue, upstream):
    """Check out the queue tip, rebuild its derived files and return the resulting tree."""
    worktree = Path(tempfile.mkdtemp(prefix="fork-sync-"))
    git("worktree", "add", "-q", "--detach", str(worktree), queue)
    try:
        remaining = patchqueue.finalize(manifest, upstream, worktree)
        if remaining:
            raise RuntimeError(f"Clean queue left unmerged paths: {remaining}")
        return git("-C", str(worktree), "write-tree")
    finally:
        git("worktree", "remove", "--force", str(worktree))
        shutil.rmtree(worktree, ignore_errors=True)


def product_version(commit):
    shown = subprocess.run(["git", "show", f"{commit}:{VERSION_FILE}"], text=True,
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    return json.loads(shown.stdout).get("version") if shown.returncode == 0 else None


def stops(pending):
    """Return the pending upstream commits that need their own checkpoint, ending at the tip.

    Fork stable releases pair each upstream product version with a checkpoint at that version,
    so the last commit before each version change is integrated separately.
    """
    versions = [product_version(commit) for commit in pending]
    return [c for i, c in enumerate(pending[:-1]) if versions[i] != versions[i + 1]] + [pending[-1]]


def catchup(branch, source, upstream_branch="master", manifest=None):
    """Integrate upstream up to its tip, one checkpoint per product version; return both tips."""
    manifest = manifest or patchqueue.Manifest()
    destination = f"refs/heads/{branch}"
    git("fetch", "--no-tags", "origin", destination)
    fork = git("rev-parse", "FETCH_HEAD^{commit}")
    git("fetch", "--no-tags", source, f"refs/heads/{upstream_branch}")
    target = git("rev-parse", "FETCH_HEAD^{commit}")

    # A rewritten upstream must not silently replay an unrelated replacement history.
    previous = git("log", "-1", "--first-parent", "--grep", f"^{TRAILER}: [0-9a-f]\\{{40\\}}$",
                   "--format=%(trailers:key=Fork-Upstream,valueonly)", fork)
    if previous and not ancestor(previous, target):
        raise RuntimeError(f"Upstream history no longer contains checkpoint {previous}")
    pending = git("rev-list", "--first-parent", "--reverse", target, f"^{fork}").splitlines()
    if pending and not ancestor(git("rev-parse", f"{pending[0]}^1"), fork):
        raise RuntimeError("First pending upstream commit has no integrated first parent")
    if pending and subprocess.run(["git", "config", "--get", "remote.origin.promisor"], stdout=subprocess.DEVNULL).returncode == 0:
        # The workflow checks out only the current files, because most hours bring nothing to integrate.
        # A replay reads files of the whole history, and requesting them one by one takes far longer.
        git("fetch", "--refetch", "--no-filter", "--no-tags", "origin", destination)
    integrated = 0
    for stop in stops(pending) if pending else []:
        end = pending.index(stop) + 1
        fork = integrate(manifest, destination, fork, stop, end - integrated)
        integrated = end
    return fork, target


def integrate(manifest, destination, fork, target, count):
    """Push one checkpoint that integrates upstream `target` into `fork`; return the checkpoint."""
    # The true merge base also covers upstream topic branches the fork merged before master did.
    bases = git("merge-base", "--all", fork, target).split()
    if len(bases) != 1:
        raise RuntimeError(f"Fork and upstream have {len(bases)} merge bases; merge {target} by hand")
    try:
        queue, results, _ = patchqueue.replay(manifest, bases[0], fork, target, blame=True)
    except patchqueue.Unowned as error:
        raise UnownedPaths(target, fork, error.paths) from error
    conflicts = [r for r in results if r["conflicts"]]
    if conflicts:
        raise TopicConflict(target, fork, conflicts)
    try:
        tree = build_tree(manifest, queue, target)
    except patchqueue.FinalizeError as error:
        raise FinalizeFailed(target, fork, error) from error

    subject = git("show", "-s", "--format=%s", target)
    suffix = f" ({count} upstream commits)" if count > 1 else ""
    checkpoint = git("commit-tree", tree, "-p", fork, "-p", target,
                     "-m", f"Sync upstream: {subject}{suffix}",
                     "-m", f"{TRAILER}: {target}\n{QUEUE_TRAILER}: {queue}")
    view = git("ls-remote", "origin", f"refs/heads/{QUEUE_BRANCH}").partition("\t")[0]
    # Atomic: the read-only queue view moves only together with the fast-forward checkpoint push.
    git("push", "--atomic", f"--force-with-lease=refs/heads/{QUEUE_BRANCH}:{view}", "origin",
        f"{queue}:refs/heads/{QUEUE_BRANCH}", f"{checkpoint}:{destination}")
    return checkpoint


def issues(repo, state="open"):
    """Return {key: number} for workflow-opened blocker issues, keyed by marker kind and subject."""
    result = command("gh", "api", "--paginate", "--slurp",
                     f"repos/{repo}/issues?state={state}&creator=github-actions%5Bbot%5D&per_page=100",
                     stdout=subprocess.PIPE)
    blockers = {}
    for page in json.loads(result.stdout):
        for issue in page:
            line = (issue.get("body") or "").partition("\n")[0].strip()
            if line in (FINALIZE_MARKER, UNOWNED_MARKER):
                blockers[(line, None)] = issue["number"]
            for marker in (LEGACY_MARKER, TOPIC_MARKER):
                if line.startswith(marker) and line.endswith(" -->"):
                    blockers[(marker, line[len(marker):-4])] = issue["number"]
    return blockers


def short(commit):
    return f"[`{commit[:12]}`](https://github.com/deepseek-ai/deepseek-harness/commit/{commit})"


def topic_body(repo, branch, error, result):
    files = "".join(f"- `{path}`\n" for path in result["conflicts"])
    first = result.get("first_conflicting_upstream")
    origin = f"The first conflicting upstream commit is {short(first)}.\n\n" if first else ""
    return (f"{TOPIC_MARKER}{result['topic']} -->\n"
            f"Topic `{result['topic']}` conflicts with upstream {short(error.upstream)} on `{branch}`.\n\n"
            f"{origin}Conflicting paths:\n\n{files}\n"
            f"Merge {short(error.upstream)} on the default branch, resolve only these paths, run "
            "`patchqueue.py finalize`, push, then run **Fork Sync · upstream recovery**. "
            f"See the [recovery steps](https://github.com/{repo}/{README}).")


def finalize_body(repo, branch, error):
    return (f"{FINALIZE_MARKER}\n"
            f"Every topic applied to upstream {short(error.upstream)}, but `{error.error.step}` failed "
            f"while rebuilding `{branch}`.\n\n```text\n{error.error.output[-4000:]}\n```\n\n"
            f"Fix it on the default branch, then run **Fork Sync · upstream recovery**. "
            f"See the [recovery steps](https://github.com/{repo}/{README}).")


def unowned_body(repo, error):
    paths = "".join(f"- `{path}`\n" for path in error.paths)
    return (f"{UNOWNED_MARKER}\n"
            "These changed paths belong to no topic in `.github/fork-sync/topics.toml`:\n\n"
            f"{paths}\nAdd them to a topic on the default branch, then run **Fork Sync · upstream recovery**. "
            f"See the [recovery steps](https://github.com/{repo}/{README}).")


def report(repo, key, title, body, blockers):
    """Keep exactly one open issue per blocker key, reusing a closed one when it exists."""
    if key in blockers:
        command("gh", "issue", "edit", str(blockers[key]), "-R", repo, "--body", body)
        return
    closed = issues(repo, "closed")
    if key in closed:
        command("gh", "issue", "reopen", str(closed[key]), "-R", repo)
        command("gh", "issue", "edit", str(closed[key]), "-R", repo, "--body", body)
    else:
        command("gh", "issue", "create", "-R", repo, "--title", title, "--body", body)


def resolved(blockers, error, head):
    """Return the open blocker keys that the current run proves repaired."""
    keys = []
    for key in blockers:
        marker, subject = key
        if marker == LEGACY_MARKER:
            if ancestor(subject, head):
                keys.append(key)
        elif marker == UNOWNED_MARKER:
            if not isinstance(error, UnownedPaths):
                keys.append(key)
        elif marker == TOPIC_MARKER:
            if isinstance(error, TopicConflict):
                if subject not in {r["topic"] for r in error.results}:
                    keys.append(key)
            elif error is None or isinstance(error, FinalizeFailed):
                keys.append(key)
        elif marker == FINALIZE_MARKER and error is None:
            keys.append(key)
    return keys


def run(recovery):
    repo = os.environ["GITHUB_REPOSITORY"]
    branch = os.environ["FORK_BRANCH"]
    blockers = issues(repo)
    if blockers and not recovery:
        print("Hourly sync paused by open blocker issue(s):", *blockers.values())
        return

    try:
        head, upstream = catchup(branch, UPSTREAM)
    except Blocked as error:
        for key in resolved(blockers, error, error.fork):
            command("gh", "issue", "close", str(blockers[key]), "-R", repo)
        if isinstance(error, TopicConflict):
            for result in error.results:
                report(repo, (TOPIC_MARKER, result["topic"]),
                       f"Fork topic conflict: {result['topic']}",
                       topic_body(repo, branch, error, result), blockers)
        elif isinstance(error, FinalizeFailed):
            report(repo, (FINALIZE_MARKER, None), "Fork sync rebuild failed",
                   finalize_body(repo, branch, error), blockers)
        else:
            report(repo, (UNOWNED_MARKER, None), "Fork topics miss changed paths",
                   unowned_body(repo, error), blockers)
        raise

    keys = resolved(blockers, None, head)
    for key in keys:
        command("gh", "issue", "close", str(blockers[key]), "-R", repo)
    for key in set(blockers) - set(keys):
        raise RuntimeError(f"Unresolved issue #{blockers[key]} references {key[1]} outside synced history")

    with Path(os.environ["GITHUB_OUTPUT"]).open("a") as output:
        print(f"head={head}\nupstream={upstream}", file=output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--recovery", action="store_true", help="retry while a blocker issue is open")
    run(parser.parse_args().recovery)
