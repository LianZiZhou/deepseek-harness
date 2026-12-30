# Fork CI triage

[Fork CI · failure triage](../workflows/fork-ci-triage.yml) starts one Claude Code session when a scheduled run on the fork's default branch fails. It watches Fork Sync · upstream, Fork Sync · pi-ai and Fork Release · desktop and CLI. Only `schedule` runs and the nightly builds that Fork Release · nightly request dispatches count; pull request runs and manual dispatches never start a session.

## Dispatch

[`dispatch.py`](dispatch.py) runs for each qualifying failure, one at a time:

1. An open issue labelled `ci-triage` is the lock. While one is open, the failure is added to it as a comment and no session starts.
2. Each workflow may start at most `CI_TRIAGE_DAILY_LIMIT` sessions (default 2) in 24 hours. A failure over the limit goes to an open `needs-human` issue for that workflow instead.
3. Otherwise it opens a `ci-triage` lock issue and calls the scheduled task's API trigger. The fire payload is JSON with `repository`, `lock_issue`, `run_id`, `run_attempt`, `workflow` and `summary`. If the call fails, the lock issue gets a comment with the HTTP status and the API error type and message, is closed with `needs-human`, and the dispatch job fails.

Configure two Actions secrets: `CI_TRIAGE_FIRE_URL`, the API trigger's fire URL, and `CI_TRIAGE_FIRE_TOKEN`, its token. A missing secret fails the dispatch job before any issue opens. Run the tests with `python3 -B -m unittest discover -s .github/fork-ci-triage`.

## Session runbook

The session follows these steps in order and stops at the first step it cannot complete, recording why on the lock issue.

1. Attach this repository, check out the default branch, and confirm the lock issue from the payload is open and labelled `ci-triage`. If it is not, stop.
2. Read the failed run, its failed jobs and their logs (`gh api repos/{repo}/actions/runs/{run_id}/jobs`, then `actions/jobs/{job_id}/logs`). Read every comment on the lock issue: each queued failure is handled in the same session.
3. If a later run of the same workflow on the default branch has already succeeded and the failure does not recur, close the lock issue as resolved by that run.
4. Classify each failure:
   - **Transient**: network or registry errors, rate limits, runner loss, an upstream service outage, or a timeout with no code cause. If the run's attempt is 1, re-run its failed jobs once (`POST actions/runs/{run_id}/rerun-failed-jobs`) and wait for the result. A pass ends the triage; a repeat of the same failure is treated as a defect or needs a human.
   - **Sync blocker**: Fork Sync · upstream opened a blocker issue (topic conflict, rebuild failure or unowned paths). Follow [Resolve a blocked sync](../fork-sync/README.md#resolve-a-blocked-sync), committing the resolution on a `claude/` branch instead of the default branch.
   - **Defect**: a fork change no longer builds, tests or packages. Fix the cause on a `claude/` branch cut from the default branch. A new fork path must also match a topic in [`topics.toml`](../fork-sync/topics.toml).
   - **Needs a human**: secrets, billing, permissions, runner configuration, or a fix that changes product behaviour. Explain what is needed on the lock issue and add `needs-human`.
5. Push the branch, run the checks [dsh-pre-push-checks](../../.agents/skills/dsh-pre-push-checks/SKILL.md) selects for the diff, and open a pull request into the default branch that links the lock issue. CI runs only on pull requests.
6. When every check on the pull request has passed, merge it and delete the branch. Rebase-merge ordinary fixes. Merge a sync blocker resolution with a merge commit, because its upstream parent must stay in the history. Never push the default branch directly, force-push it, or skip, disable or loosen a test to get a green run.
7. Confirm the fix on the default branch: run Fork Sync · upstream recovery after a sync blocker, dispatch Fork Sync · pi-ai after a pi-ai fix, and otherwise let the next scheduled run confirm it.
8. Close the lock issue with a summary of each failure, its classification, and the runs, commits and pull requests involved. A failure that still needs a maintainer keeps or gets an open `needs-human` issue.
