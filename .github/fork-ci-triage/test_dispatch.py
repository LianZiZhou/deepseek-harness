"""Exercise the triage lock, the daily session limit and session start failures against a fake GitHub API."""

from datetime import datetime, timedelta, timezone
import unittest

import dispatch

REPO = "owner/repo"
NOW = datetime(2026, 12, 4, 12, tzinfo=timezone.utc)
RUN = {"id": 7, "name": "Fork upstream sync", "html_url": "https://example.test/runs/7", "run_attempt": 1,
       "event": "schedule", "conclusion": "failure", "head_sha": "abc", "head_branch": "main"}
JOBS = [{"name": "sync", "conclusion": "failure", "html_url": "https://example.test/jobs/1"},
        {"name": "other", "conclusion": "success", "html_url": "https://example.test/jobs/2"}]


class FakeGitHub:
    def __init__(self, issues=()):
        self.issues = list(issues)
        self.labels = []
        self.calls = []

    def __call__(self, *args, payload=None):
        method, path = (args[1], args[2]) if args[0] == "-X" else ("GET", args[0])
        self.calls.append((method, path, payload))
        if method == "GET" and "/labels?" in path:
            return [{"name": name} for name in self.labels]
        if method == "POST" and path.endswith("/labels"):
            self.labels.append(payload["name"])
            return payload
        if method == "GET" and "/issues?" in path:
            query = dict(part.split("=") for part in path.partition("?")[2].split("&"))
            return [issue for issue in self.issues if query["labels"] in issue["labels"]
                    and query["state"] in ("all", issue["state"])]
        if method == "POST" and path.endswith("/issues"):
            issue = {"number": 100 + len(self.issues), "state": "open", "labels": payload["labels"],
                     "body": payload["body"], "created_at": NOW.isoformat()}
            self.issues.append(issue)
            return issue
        return {}

    def posted(self, suffix):
        return [payload for method, path, payload in self.calls if method in ("POST", "PATCH") and path.endswith(suffix)]


def issue(number, kind, state="open", age=timedelta(hours=1), labels=(dispatch.LOCK_LABEL,), workflow=RUN["name"]):
    return {"number": number, "state": state, "labels": list(labels),
            "body": dispatch.marker(workflow, kind) + "\nbody", "created_at": (NOW - age).isoformat()}


class DispatchTest(unittest.TestCase):
    def run_dispatch(self, api, post=lambda *_: {"claude_code_session_url": "https://claude.test/s"}):
        return dispatch.dispatch(REPO, RUN, JOBS, 2, "https://fire.test", "token", NOW, api, post)

    def test_starts_a_session_behind_a_new_lock_issue(self):
        api, fired = FakeGitHub(), []
        outcome = self.run_dispatch(api, lambda url, token, text: fired.append(text) or {"claude_code_session_url": "u"})
        self.assertEqual(outcome, "started")
        self.assertEqual(sorted(api.labels), sorted(dispatch.LABELS))
        lock = api.issues[0]
        self.assertEqual(lock["labels"], [dispatch.LOCK_LABEL])
        self.assertIn("[sync](https://example.test/jobs/1)", lock["body"])
        self.assertNotIn("other", lock["body"])
        self.assertIn('"lock_issue": 100', fired[0])

    def test_queues_a_failure_on_the_open_lock(self):
        api = FakeGitHub([issue(5, "session", workflow="Fork pi-ai sync")])
        self.assertEqual(self.run_dispatch(api, lambda *_: self.fail("fired while locked")), "queued")
        self.assertEqual(len(api.posted("/issues/5/comments")), 1)
        self.assertEqual(len(api.issues), 1)

    def test_limits_sessions_per_workflow_per_day(self):
        api = FakeGitHub([issue(1, "session", "closed"), issue(2, "session", "closed"),
                          issue(3, "session", "closed", workflow="Fork pi-ai sync")])
        self.assertEqual(self.run_dispatch(api, lambda *_: self.fail("fired over the limit")), "limited")
        held = api.issues[-1]
        self.assertEqual(held["labels"], [dispatch.HUMAN_LABEL])
        self.assertEqual(self.run_dispatch(api, lambda *_: self.fail("fired over the limit")), "limited")
        self.assertEqual(len(api.posted(f"/issues/{held['number']}/comments")), 1)

    def test_older_sessions_do_not_count(self):
        api = FakeGitHub([issue(1, "session", "closed", timedelta(hours=25)), issue(2, "session", "closed")])
        self.assertEqual(self.run_dispatch(api), "started")

    def test_missing_secrets_fail_before_opening_a_lock(self):
        api = FakeGitHub()
        with self.assertRaisesRegex(RuntimeError, "CI_TRIAGE_FIRE_URL"):
            dispatch.dispatch(REPO, RUN, JOBS, 2, "", "", NOW, api)
        self.assertEqual(api.issues, [])

    def test_failed_start_releases_the_lock_for_a_maintainer(self):
        api = FakeGitHub()

        def refuse(*_):
            raise OSError("401")

        with self.assertRaises(OSError):
            self.run_dispatch(api, refuse)
        closed = api.posted("/issues/100")[-1]
        self.assertEqual(closed["state"], "closed")
        self.assertIn(dispatch.HUMAN_LABEL, closed["labels"])

    def test_api_errors_report_their_type_and_message(self):
        body = b'{"type": "error", "error": {"type": "invalid_request_error", "message": "Routine is paused"}}'
        self.assertEqual(dispatch.error_message(body), "invalid_request_error: Routine is paused")
        self.assertEqual(dispatch.error_message(b"<html>Bad</html>"), "<html>Bad</html>")
        self.assertEqual(dispatch.error_message(b""), "empty response body")


if __name__ == "__main__":
    unittest.main()
