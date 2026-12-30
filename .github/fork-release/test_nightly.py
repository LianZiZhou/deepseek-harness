"""Nightly request decisions over GitHub run titles, job states and branch push activity."""

from datetime import datetime, timedelta, timezone
import unittest
from unittest.mock import patch

import nightly

SHA = "a" * 40
OTHER = "b" * 40


class NightlyTests(unittest.TestCase):
    def test_only_nightly_release_runs_have_targets(self):
        self.assertEqual(nightly.nightly_target({"display_title": f"Fork nightly {SHA}"}), SHA)
        for title in ("Fork release reconciliation", f"Fork nightly {SHA[:12]}", ""):
            with self.subTest(title=title):
                self.assertIsNone(nightly.nightly_target({"display_title": title}))

    def test_runs_publishing_a_release_or_feed_are_left_to_finish(self):
        self.assertTrue(nightly.finishing([{"status": "in_progress", "name": "publish-runtime"}]))
        self.assertTrue(nightly.finishing([{"status": "in_progress", "name": "build (x) / publish"}]))
        self.assertTrue(nightly.finishing([{"status": "in_progress", "name": "feeds"}]))
        self.assertFalse(nightly.finishing([{"status": "queued", "name": "build (x) / publish"},
                                            {"status": "in_progress", "name": "build (x) / package (desktop)"},
                                            {"status": "completed", "name": "feeds"}]))

    def test_new_request_survives_a_superseded_build_finishing_during_cancellation(self):
        run = {"id": 1, "status": "in_progress", "display_title": f"Fork nightly {OTHER}", "html_url": "old"}
        responses = [{"workflow_runs": [run]}, {"jobs": []}, {"status": "completed"}]
        error = nightly.subprocess.CalledProcessError(1, "gh")
        with (patch.object(nightly, "api", side_effect=responses),
              patch.object(nightly.release, "output", side_effect=error)):
            self.assertFalse(nightly.supersede(SHA))

    def test_duplicate_and_stale_requests_do_not_dispatch_or_wait(self):
        for tag in (f"fork-nightly-{SHA}", f"fork-runtime-{SHA}"):
            with (self.subTest(tag=tag), patch.object(nightly, "branch_head", return_value=SHA),
                  patch.object(nightly, "supersede", return_value=False),
                  patch.object(nightly.release, "release_list", return_value={tag: {"draft": False}}),
                  patch.object(nightly.release, "integrated") as integrated,
                  patch.object(nightly.subprocess, "run") as dispatch):
                nightly.request("main", SHA)
                nightly.request("main", OTHER)
                integrated.assert_not_called()
                dispatch.assert_not_called()

    def test_request_retries_a_private_patch_without_waiting(self):
        with (patch.object(nightly, "branch_head", return_value=SHA),
              patch.object(nightly, "supersede", return_value=False),
              patch.object(nightly.release, "release_list", return_value={f"fork-runtime-{SHA}": {"draft": True}}),
              patch.object(nightly.release, "integrated", return_value=OTHER),
              patch.object(nightly.time, "sleep") as sleep, patch.object(nightly.subprocess, "run") as dispatch):
            nightly.request("main", SHA)
            sleep.assert_not_called()
            self.assertIn(f"sync_sha={SHA}", dispatch.call_args.args[0])

    def test_new_head_during_quiet_period_skips_full_build(self):
        with (patch.object(nightly, "branch_head", side_effect=[SHA, OTHER]),
              patch.object(nightly, "api", return_value=[]), patch.object(nightly.time, "sleep")):
            self.assertFalse(nightly.ready_for_full_build("main", SHA, timedelta(minutes=15)))

    def test_quiet_period_starts_at_the_push_that_moved_the_branch(self):
        now = datetime(2026, 12, 17, 15, tzinfo=timezone.utc)
        quiet = timedelta(minutes=15)
        activities = [{"after": SHA, "timestamp": "2026-12-17T14:50:00Z"},
                      {"after": OTHER, "timestamp": "2026-12-17T14:40:00Z"}]
        self.assertEqual(nightly.quiet_deadline(activities, SHA, now, quiet),
                         datetime(2026, 12, 17, 15, 5, tzinfo=timezone.utc))
        self.assertEqual(nightly.quiet_deadline(activities[1:], SHA, now, quiet), now + quiet)


if __name__ == "__main__":
    unittest.main()
