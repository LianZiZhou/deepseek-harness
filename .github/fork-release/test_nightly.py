"""Nightly request decisions over GitHub run titles, job states and branch push activity."""

from datetime import datetime, timedelta, timezone
import unittest

import nightly

SHA = "a" * 40
OTHER = "b" * 40


class NightlyTests(unittest.TestCase):
    def test_only_nightly_release_runs_have_targets(self):
        self.assertEqual(nightly.nightly_target({"display_title": f"Fork nightly {SHA}"}), SHA)
        for title in ("Fork desktop release", f"Fork nightly {SHA[:12]}", ""):
            with self.subTest(title=title):
                self.assertIsNone(nightly.nightly_target({"display_title": title}))

    def test_runs_publishing_a_release_or_feed_are_left_to_finish(self):
        self.assertTrue(nightly.finishing([{"status": "in_progress", "name": "build (x) / publish"}]))
        self.assertTrue(nightly.finishing([{"status": "in_progress", "name": "feeds"}]))
        self.assertFalse(nightly.finishing([{"status": "queued", "name": "build (x) / publish"},
                                            {"status": "in_progress", "name": "build (x) / package (desktop)"},
                                            {"status": "completed", "name": "feeds"}]))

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
