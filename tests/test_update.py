import json
import sys
import tempfile
import unittest
import urllib.error
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import update as u  # noqa: E402


def row(s, e, v, filed, fy=None, fp=None, form="10-Q"):
    r = {"end": e, "val": v, "filed": filed, "fy": fy, "fp": fp, "form": form}
    if s:
        r["start"] = s
    return r


# 以下兩組是 SEC 上的真實數字：蘋果 2020 年 1 拆 4、輝達 FY2026 每股盈餘
AAPL_SHARES = [
    row("2018-09-30", "2019-09-28", 4648913000, "2019-10-31"),
    row("2018-09-30", "2019-09-28", 18595651000, "2020-10-30"),
    row("2019-09-29", "2019-12-28", 4454604000, "2020-01-29"),
    row("2019-09-29", "2019-12-28", 17818417000, "2021-01-28"),
    row("2020-03-29", "2020-06-27", 4354788000, "2020-07-31"),
    row("2020-03-29", "2020-06-27", 17419154000, "2021-07-28"),
    row("2019-09-29", "2020-09-26", 17528214000, "2020-10-30"),
    row("2019-09-29", "2020-09-26", 17528214000, "2021-10-29"),
]
NVDA_EPS = [
    row("2025-01-27", "2025-04-27", 0.76, "2025-05-28", 2026, "Q1"),
    row("2025-01-27", "2025-07-27", 1.84, "2025-08-27", 2026, "Q2"),
    row("2025-04-28", "2025-07-27", 1.08, "2025-08-27", 2026, "Q2"),
    row("2025-01-27", "2025-10-26", 3.14, "2025-11-19", 2026, "Q3"),
    row("2025-07-28", "2025-10-26", 1.30, "2025-11-19", 2026, "Q3"),
    row("2025-01-27", "2026-01-25", 4.90, "2026-02-25", 2026, "FY", "10-K"),
]


class Calc(unittest.TestCase):
    def test_split_detected_from_real_apple_data(self):
        self.assertEqual(u.find_splits(AAPL_SHARES), [("2020-10-30", 4)])
        s = u.find_splits(AAPL_SHARES)
        self.assertEqual(u.split_factor("2020-07-31", s), 4)
        self.assertEqual(u.split_factor("2020-10-30", s), 1)

    def test_q4_and_labels_from_real_nvidia_data(self):
        ni = [dict(r, val=r["val"] * 100) for r in NVDA_EPS]
        f = {"us-gaap": {"EarningsPerShareDiluted": {"units": {"USD/shares": NVDA_EPS}},
                         "NetIncomeLoss": {"units": {"USD": ni}}}}
        fin = u.build_financials(f)
        q = fin["quarters"]
        self.assertEqual([x["label"] for x in q], ["FY2026 Q1", "FY2026 Q2", "FY2026 Q3", "FY2026 Q4"])
        self.assertEqual([x["eps"] for x in q], [0.76, 1.08, 1.30, 1.76])
        self.assertEqual([x.get("epsCalc", False) for x in q], [False, False, False, True])
        self.assertEqual([x["cal"] for x in q], ["2025Q1", "2025Q2", "2025Q3", "2025Q4"])
        self.assertEqual((fin["annual"][0]["label"], fin["annual"][0]["eps"]), ("FY2026", 4.90))

    def test_cash_flow_ytd_to_quarter(self):
        flow = {("2025-01-01", "2025-03-31"): 10, ("2025-01-01", "2025-06-30"): 25,
                ("2025-01-01", "2025-09-30"): 45, ("2025-01-01", "2025-12-31"): 70}
        q, a, _ = u.to_periods(flow)
        self.assertEqual([q[k] for k in sorted(q)], [10, 15, 20, 25])
        self.assertEqual(list(a.values()), [70])

    def test_fill_q4_across_tags(self):
        q = {date(2025, 3, 31): 45, date(2025, 6, 30): 45, date(2025, 9, 30): 46}
        u.fill_q4(q, {date(2025, 12, 31): 182})
        self.assertEqual(q[date(2025, 12, 31)], 46)
        q.pop(date(2025, 12, 31))
        u.fill_q4(q, {date(2025, 12, 31): 280})
        self.assertNotIn(date(2025, 12, 31), q)

    def test_ifrs_foreign_currency(self):
        r = [row("2025-01-01", "2025-12-31", 3e12, "2026-04-15", 2025, "FY", "20-F")]
        fin = u.build_financials({"ifrs-full": {"Revenue": {"units": {"TWD": r}}}})
        self.assertEqual((fin["currency"], fin["annual"][0]["rev"], fin["quarters"]), ("TWD", 3e12, []))


class Calendar(unittest.TestCase):
    def filings(self, pairs):
        out = []
        for end, rel, filed, form in pairs:
            if rel:
                out.append({"accessionNumber": "0-1-1", "filingDate": rel, "reportDate": rel, "form": "8-K",
                            "items": "2.02,9.01", "primaryDocument": "r.htm"})
            if filed:
                out.append({"accessionNumber": "0-1-2", "filingDate": filed, "reportDate": end, "form": form,
                            "items": "", "primaryDocument": "q.htm"})
        return out

    # 蘋果真實日期
    AAPL = [("2025-12-27", "2026-01-29", "2026-01-30", "10-Q"), ("2026-03-28", "2026-04-30", "2026-05-01", "10-Q"),
            ("2026-06-27", "2026-07-30", "2026-07-31", "10-Q"), ("2026-09-26", "2026-11-02", "2026-11-03", "10-K")]

    def test_next_date(self):
        f = self.filings(self.AAPL)
        ann, nxt = u.estimate_next(u.announcements(f, 1), f, 1, date(2026, 12, 27))
        self.assertEqual(ann[-1]["date"], "2026-11-02")
        self.assertEqual((nxt["date"], nxt["period"], nxt["overdue"]), ("2027-01-28", "2026-12", False))

    def test_released_before_10q(self):
        f = self.filings(self.AAPL + [("2026-12-26", "2027-01-28", None, None)])
        ann, nxt = u.estimate_next(u.announcements(f, 1), f, 1, date(2027, 1, 29))
        self.assertTrue(ann[-1]["pending"])
        self.assertEqual(nxt["date"], "2027-04-29")

    def test_alpha_vantage(self):
        t = "symbol,name,reportDate,fiscalDateEnding,estimate,currency\nBRK.B,B,2027-02-27,2026-12-31,,USD\nAAPL,A,2027-01-28,2026-12-31,2.9,USD\n"
        r = u.parse_av_calendar(t, date(2026, 12, 27))
        self.assertEqual((r["BRK-B"]["date"], r["AAPL"]["epsEst"]), ("2027-02-27", 2.9))
        with self.assertRaises(RuntimeError):
            u.parse_av_calendar('{"Information": "limit"}', date(2026, 12, 27))


class EndToEnd(unittest.TestCase):
    def test_watchlist(self):
        w = u.read_watchlist("# x\nbrk.b｜波克夏｜金融\nTSM\nTSM\n")
        self.assertEqual(w[0], {"ticker": "BRK-B", "zh": "波克夏", "industry": "金融"})
        self.assertEqual(len(w), 2)

    def test_partial_failure_keeps_old_data(self):
        class Fake:
            broken = False

            def json(self, url):
                if "tickers" in url:
                    return {"0": {"ticker": "AAA", "cik_str": 1}, "1": {"ticker": "BBB", "cik_str": 2}}
                if "submissions" in url:
                    if self.broken and "0002" in url:
                        raise RuntimeError("HTTP 503")
                    return {"name": "X", "sic": "3674", "filings": {"recent": {}, "files": []}}
                raise urllib.error.HTTPError(url, 404, "", {}, None)
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            wl = t / "w.txt"
            wl.write_text("AAA\nBBB\nNOPE\n", encoding="utf-8")
            h = Fake()
            self.assertEqual(u.main(h, wl, t / "d", date(2026, 12, 27)), 0)
            h.broken = True
            self.assertEqual(u.main(h, wl, t / "d", date(2026, 12, 27)), 0)
            idx = json.loads((t / "d" / "index.json").read_text(encoding="utf-8"))
            self.assertEqual([c["ticker"] for c in idx["companies"]], ["AAA", "BBB"])
            self.assertEqual(idx["companies"][0]["industry"], "半導體")
            self.assertEqual(len(idx["warnings"]), 2)
            wl.write_text("AAA\n", encoding="utf-8")
            u.main(h, wl, t / "d", date(2026, 12, 27))
            self.assertFalse((t / "d" / "company" / "BBB.json").exists())


if __name__ == "__main__":
    unittest.main()
