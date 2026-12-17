"""Request a fork nightly for the default-branch head after the branch stays unchanged for a quiet period."""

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
FINISHING_JOBS = {"publish", "feeds"}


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
            release.output("gh", "api", "-X", "POST", f"repos/{release.FORK}/actions/runs/{run['id']}/cancel")
    return building


def main():
    branch, sha = os.environ["DEFAULT_BRANCH"], os.environ["NIGHTLY_SHA"]
    quiet = timedelta(minutes=int(os.environ["NIGHTLY_QUIET_MINUTES"]))
    if not release.SHA.fullmatch(sha):
        sys.exit("NIGHTLY_SHA must be a full commit SHA")
    if branch_head(branch) != sha:
        print(f"{sha} is no longer the head of {branch}; its successor requests the nightly")
        return
    upstream = release.integrated(sha)
    if supersede(sha):
        print(f"A nightly build of {sha} is already queued or running")
        return
    published = release.release_list(release.FORK).get(f"fork-nightly-{sha}")
    if published and not published["draft"]:
        print(f"fork-nightly-{sha} is already published")
        return
    activities = api(f"activity?ref=refs/heads/{branch}&per_page=10")
    deadline = quiet_deadline(activities, sha, datetime.now(timezone.utc), quiet)
    remaining = (deadline - datetime.now(timezone.utc)).total_seconds()
    if remaining > 0:
        print(f"Waiting until {deadline.isoformat()} for further pushes to {branch}")
        time.sleep(remaining)
    if branch_head(branch) != sha:
        print(f"{branch} moved during the quiet period; its new head requests the nightly")
        return
    subprocess.run(["gh", "workflow", "run", RELEASE_WORKFLOW, "--repo", release.FORK, "--ref", branch,
                    "-f", f"sync_sha={sha}", "-f", f"upstream_sha={upstream}"], check=True)


if __name__ == "__main__":
    if os.environ["GITHUB_REPOSITORY"].lower() != release.FORK.lower():
        sys.exit("Fork nightlies run only in the fork")
    main()
