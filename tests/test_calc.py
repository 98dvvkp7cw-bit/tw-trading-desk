"""核心計算的單元測試：python3 -m unittest discover -s tw-trading-desk/tests"""
import random
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import build  # noqa: E402
import fetch_options as fo  # noqa: E402
import research  # noqa: E402
from lib import num, roc_to_iso  # noqa: E402


class Parse(unittest.TestCase):
    def test_num(self):
        self.assertEqual(num("1,234"), 1234)
        self.assertEqual(num("-12.5"), -12.5)
        self.assertIsNone(num("--"))
        self.assertIsNone(num(""))
        self.assertEqual(num("+3"), 3)

    def test_roc(self):
        self.assertEqual(roc_to_iso("115/11/02"), "2026-11-02")
        self.assertEqual(roc_to_iso("115年12月02日"), "2026-12-02")
        self.assertEqual(roc_to_iso("1151208"), "2026-12-08")


class Gaps(unittest.TestCase):
    def test_unfilled_up_gap(self):
        rows = [["d1", 100, 102, 99, 101], ["d2", 105, 107, 104, 106], ["d3", 106, 108, 105, 107]]
        g = build.find_gaps(rows)
        self.assertEqual(len(g), 1)
        self.assertEqual((g[0]["lo"], g[0]["hi"], g[0]["kind"]), (102, 104, "up"))

    def test_filled_gap_removed(self):
        rows = [["d1", 100, 102, 99, 101], ["d2", 105, 107, 104, 106], ["d3", 103, 104, 101, 102]]
        self.assertEqual(build.find_gaps(rows), [])

    def test_partial_fill_shrinks(self):
        rows = [["d1", 100, 102, 99, 101], ["d2", 106, 108, 105, 107], ["d3", 104, 106, 103.5, 105]]
        g = build.find_gaps(rows)
        self.assertEqual((g[0]["lo"], g[0]["hi"]), (102, 103.5))


class Profile(unittest.TestCase):
    def test_peak_at_dense_zone(self):
        bars = [(101, 99, 1000)] * 10 + [(120, 80, 100)]
        bins, nodes = build.volume_profile(bars, 20)
        self.assertTrue(99 <= nodes[0]["mid"] <= 101)
        self.assertAlmostEqual(sum(b[2] for b in bins), 10100, delta=5)


class Options(unittest.TestCase):
    def test_iv_roundtrip(self):
        for call in (True, False):
            p = fo.black76(20000, 20500, 30 / 365, 0.22, call)
            self.assertAlmostEqual(fo.implied_vol(p, 20000, 20500, 30 / 365, call), 0.22, places=3)

    def test_iv_below_intrinsic(self):
        self.assertIsNone(fo.implied_vol(100, 20000, 19500, 0.1, True))

    def test_summary_walls_are_otm(self):
        chains = {"202612": {"exp": "2026-12-16", "k": {
            19500: [None, 600, 9000, 0, None, 50, 100, 0],   # 價內買權 OI 很大，不應被選為買權牆
            20000: [None, 250, 500, 0, None, 250, 600, 0],
            20500: [None, 60, 3000, 0, None, 560, 50, 0],
            19000: [None, 1050, 10, 0, None, 20, 2500, 0],
        }, "n": {}}}
        s = fo.summarize("2026-12-01", chains)["month"]
        self.assertEqual(s["atm"], 20000)
        self.assertEqual(s["call_wall"], 20500)
        self.assertEqual(s["put_wall"], 19000)
        self.assertGreater(s["iv"], 0)


class Playbook(unittest.TestCase):
    def test_levels_bracket_price(self):
        rnd = random.Random(1)
        rows, p = [], 20000.0
        for i in range(120):
            o = p
            p = p * (1 + rnd.gauss(0, 0.01))
            rows.append([f"2026-{1 + i // 28:02d}-{1 + i % 28:02d}", o, max(o, p) * 1.003, min(o, p) * 0.997, p])
        lad = build.build_ladder("t", rows[-1][4], rows, "前日", [], [])
        pb = build.build_playbook(rows[-1][4], rows, lad, {}, {}, "x")
        self.assertTrue(pb["ok"])
        for sc in pb["scenarios"]:
            if sc["side"] == "多":
                self.assertGreater(sc["trigger_px"], pb["price"])
                self.assertGreater(sc["target_px"], sc["trigger_px"])
                self.assertLess(sc["invalid_px"], sc["trigger_px"])
            if sc["side"] == "空":
                self.assertLess(sc["trigger_px"], pb["price"])
                self.assertLess(sc["target_px"], sc["trigger_px"])


class Research(unittest.TestCase):
    def test_random_signal_is_useless(self):
        rnd = random.Random(7)
        pop = [rnd.gauss(0, 1) for _ in range(3000)]
        ev = [(str(i), pop[i * 30]) for i in range(100)]
        r = research.evaluate("t", "g", "t", "c", "r", ev, pop, 1, "1日")
        self.assertIn(r["verdict_code"], ("useless", "reverse"))

    def test_strong_signal_is_valid(self):
        rnd = random.Random(7)
        pop = [rnd.gauss(0, 1) for _ in range(3000)]
        ev = [(f"{i:04d}", rnd.gauss(0.8, 1)) for i in range(100)]
        r = research.evaluate("t2", "g", "t", "c", "r", ev, pop, 1, "1日")
        self.assertEqual(r["verdict_code"], "valid")

    def test_few_samples(self):
        r = research.evaluate("t3", "g", "t", "c", "r", [("a", 1.0)] * 5, [0.0, 1.0] * 50, 1, "1日")
        self.assertEqual(r["verdict_code"], "few")


if __name__ == "__main__":
    unittest.main()
