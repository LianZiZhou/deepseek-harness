"""立即请求运行时构建，仅在需要整包时等待默认分支的静默期。"""

from datetime import datetime, timedelta, timezone
import json
import os
import re
import subprocess
import sys
import time

import release

RELEASE_WORKFLOW = "fork-desktop-release.yml"
NIGHTLY_TITLE = re.compile(r"Fork nightly ([0-9a-f]{40})")
# Cancelling these jobs can leave a draft release or a partly replaced feed behind.
FINISHING_JOBS = {"publish-runtime", "publish", "feeds"}


def api(path, *args):
    return json.loads(release.output("gh", "api", f"repos/{release.FORK}/{path}", *args) or "null")


def branch_head(branch):
    return api(f"branches/{branch}")["commit"]["sha"]


def nightly_target(run):
    """Return the fork commit that a release run builds as a nightly, or None for reconciliation-only runs."""
    match = NIGHTLY_TITLE.fullmatch(run.get("display_title", ""))
    return match[1] if match else None


def finishing(jobs):
    """Report whether a release run is publishing a release or feed."""
    return any(job["status"] == "in_progress" and job["name"].split(" / ")[-1] in FINISHING_JOBS for job in jobs)


def quiet_deadline(activities, sha, now, quiet):
    """Return when the quiet period after the push that moved the branch to sha ends.

    An activity list that does not yet show that push starts the period now.
    """
    pushed = now
    for activity in activities:
        if activity.get("after") == sha:
            pushed = datetime.fromisoformat(activity["timestamp"].replace("Z", "+00:00"))
            break
    return pushed + quiet


def supersede(sha):
    """Cancel nightly builds of other commits; return True when a build of sha is already queued or running."""
    runs = api(f"actions/workflows/{RELEASE_WORKFLOW}/runs?per_page=50")["workflow_runs"]
    building = False
    for run in runs:
        target = nightly_target(run)
        if run["status"] == "completed" or target is None:
            continue
        if target == sha:
            building = True
        elif finishing(api(f"actions/runs/{run['id']}/jobs?per_page=100")["jobs"]):
            print(f"Letting run {run['html_url']} finish publishing {target}")
        else:
            print(f"Cancelling superseded nightly build {run['html_url']} of {target}")
            path = f"actions/runs/{run['id']}"
            try:
                release.output("gh", "api", "-X", "POST", f"repos/{release.FORK}/{path}/cancel")
            except subprocess.CalledProcessError:
                # 旧任务可能在列出任务与提交取消请求之间完成。
                if api(path)["status"] != "completed":
                    raise
    return building


def request(branch, sha):
    if not release.SHA.fullmatch(sha):
        sys.exit("NIGHTLY_SHA must be a full commit SHA")
    if branch_head(branch) != sha:
        print(f"{sha} is no longer the head of {branch}; its successor requests the nightly")
        return
    if supersede(sha):
        print(f"A nightly build of {sha} is already queued or running")
        return
    if release.nightly_published(sha, release.release_list(release.FORK)):
        print(f"A nightly or runtime patch for {sha} is already published")
        return
    upstream = release.integrated(sha)
    if branch_head(branch) == sha:
        subprocess.run(["gh", "workflow", "run", RELEASE_WORKFLOW, "--repo", release.FORK, "--ref", branch,
                        "-f", f"sync_sha={sha}", "-f", f"upstream_sha={upstream}"], check=True)


def ready_for_full_build(branch, sha, quiet):
    if branch_head(branch) != sha:
        return False
    activities = api(f"activity?ref=refs/heads/{branch}&per_page=10")
    deadline = quiet_deadline(activities, sha, datetime.now(timezone.utc), quiet)
    remaining = (deadline - datetime.now(timezone.utc)).total_seconds()
    if remaining > 0:
        print(f"Waiting until {deadline.isoformat()} for further pushes to {branch}")
        time.sleep(remaining)
    return branch_head(branch) == sha and not release.nightly_published(sha, release.release_list(release.FORK))


if __name__ == "__main__":
    if os.environ["GITHUB_REPOSITORY"].lower() != release.FORK.lower():
        sys.exit("Fork nightlies run only in the fork")
    branch, sha = os.environ["DEFAULT_BRANCH"], os.environ["NIGHTLY_SHA"]
    if sys.argv[1:] == ["quiet"]:
        quiet = timedelta(minutes=int(os.environ["NIGHTLY_QUIET_MINUTES"]))
        if ready_for_full_build(branch, sha, quiet):
            with open(os.environ["GITHUB_OUTPUT"], "a") as stream:
                print("build=true", file=stream)
    else:
        request(branch, sha)
