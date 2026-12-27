import contextlib
import io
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


    # 以下為 SEC 真實數字：Alphabet 2022 年 1 拆 20（SEC 沒有整體股數，只能由 EPS 判斷）
    GOOGL_EPS = [
        row("2021-01-01", "2021-03-31", 26.29, "2021-04-28", 2021, "Q1"),
        row("2021-01-01", "2021-03-31", 26.29, "2022-04-27", 2022, "Q1"),
        row("2021-04-01", "2021-06-30", 27.26, "2021-07-28", 2021, "Q2"),
        row("2021-04-01", "2021-06-30", 1.36, "2022-07-27", 2022, "Q2"),
        row("2021-07-01", "2021-09-30", 27.99, "2021-10-27", 2021, "Q3"),
        row("2021-07-01", "2021-09-30", 1.4, "2022-10-26", 2022, "Q3"),
        row("2021-01-01", "2021-09-30", 81.53, "2021-10-27", 2021, "Q3"),
        row("2021-01-01", "2021-09-30", 4.08, "2022-10-26", 2022, "Q3"),
        row("2021-01-01", "2021-12-31", 112.2, "2022-02-02", 2021, "FY", "10-K"),
        row("2021-01-01", "2021-12-31", 5.61, "2023-02-03", 2022, "FY", "10-K"),
    ]

    def test_split_from_eps_only(self):
        ni = [dict(r, val=1e9) for r in self.GOOGL_EPS]
        fin = u.build_financials({"us-gaap": {"EarningsPerShareDiluted": {"units": {"USD/shares": self.GOOGL_EPS}},
                                              "NetIncomeLoss": {"units": {"USD": ni}}}})
        self.assertEqual([q["eps"] for q in fin["quarters"]], [1.31, 1.36, 1.4, 1.53])

    def test_single_eps_restatement_is_not_a_split(self):
        self.assertEqual(u.find_splits([], [row("2021-01-01", "2021-12-31", 4, "2022-02-01"),
                                            row("2021-01-01", "2021-12-31", 2, "2023-02-01")]), [])

    def test_trailing_twelve_months_is_not_a_fiscal_year(self):
        # 亞馬遜在 10-Q 附上近 12 個月合計
        ni = [row("2025-01-01", "2025-12-31", 77670e6, "2026-02-06", 2025, "FY", "10-K"),
              row("2025-10-01", "2026-09-30", 134779e6, "2026-10-30", 2026, "Q3")]
        fin = u.build_financials({"us-gaap": {"NetIncomeLoss": {"units": {"USD": ni}}}})
        self.assertEqual([y["label"] for y in fin["annual"]], ["FY2025"])

    def test_first_quarter_from_half_year(self):
        q, _, _ = u.to_periods({("2026-01-01", "2026-06-30"): 100, ("2026-04-01", "2026-06-30"): 60}, backward=True)
        self.assertEqual(q[date(2026, 3, 31)], 40)

    def test_wrong_fiscal_year_is_outvoted(self):
        # SEC 把輝達 2019/04 那一季標成 FY2019，和前後不一致
        rows = [row("2018-10-29", "2019-01-27", 1, "2019-02-21", 2019, "FY", "10-K"),
                row("2019-01-28", "2019-04-28", 1, "2019-05-16", 2019, "Q1"),
                row("2019-07-29", "2019-10-27", 1, "2019-11-20", 2020, "Q3"),
                row("2019-10-28", "2020-01-26", 1, "2020-02-20", 2020, "FY", "10-K")]
        fin = u.build_financials({"us-gaap": {"NetIncomeLoss": {"units": {"USD": rows}}}})
        self.assertEqual([q["label"] for q in fin["quarters"]], ["FY2019 Q4", "FY2020 Q1", "FY2020 Q3", "FY2020 Q4"])

    def test_predecessor_facts_are_merged(self):
        new = {"us-gaap": {"Revenues": {"units": {"USD": [row("2026-07-01", "2026-09-30", 113164e6, "2026-11-02", 2026, "Q3")]}}}}
        old = {"us-gaap": {"Revenues": {"units": {"USD": [row("2026-01-01", "2026-03-31", 85138e6, "2026-05-04", 2026, "Q1")]}}}}
        q = u.build_financials(u.merge_facts(new, old))["quarters"]
        self.assertEqual([(x["label"], x["rev"]) for x in q], [("FY2026 Q1", 85138e6), ("FY2026 Q3", 113164e6)])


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


class Market(unittest.TestCase):
    """模擬 SEC 全市場資料：DEC 為一般曆年公司，SEP 的本季是第四季（只能由全年推算）。"""
    REV = {1: (100, 300), 2: (200, 400), 3: (100, 900), 4: (5, 500), 5: (100, 110), 6: (100, 250), 7: (100, 9000)}

    def json(self, url):
        import re
        if "tickers_exchange" in url:
            return {"data": [[c, f"Co {c}", f"T{c}", "OTC" if c == 6 else "NYSE"] for c in range(1, 8)]}
        if "submissions" in url:
            return {"sic": "3674"}
        qs = {}
        for c, (old, new) in self.REV.items():
            for y in (2024, 2025, 2026):
                for n in range(4):
                    v = (new if (y, n) >= (2026, 0) else old) * 1e6
                    qs[(c, y, n)] = v
        b = [("01-01", "03-31"), ("04-01", "06-30"), ("07-01", "09-30"), ("10-01", "12-31")]
        m = re.search(r"companyfacts/CIK(\d+)", url)
        if m:
            c = int(m[1])
            bad = 1000 if c == 3 else 1   # 公司 3 的兩份資料不一致，應被剔除
            rows = [row(f"{y}-{b[n][0]}", f"{y}-{b[n][1]}", v * bad, f"{y + n // 3}-{('05', '08', '11', '02')[n]}-01", y, f"Q{n + 1}")
                    for (cc, y, n), v in qs.items() if cc == c and (y, n) <= (2026, 2)]
            gp = [dict(r, val=r["val"] * (.6 if r["start"] >= "2026" else .3)) for r in rows]
            return {"facts": {"us-gaap": {"Revenues": {"units": {"USD": rows}}, "GrossProfit": {"units": {"USD": gp}}}}}
        tag, per = re.search(r"us-gaap/(\w+)/USD/CY(\w+)\.json", url).groups()
        k = {"Revenues": 1, "GrossProfit": .5}.get(tag)
        y, n = int(per[:4]), int(per[5]) - 1 if len(per) > 4 else None
        if k is None or (n is not None and (y, n) > (2026, 2)) or (n is None and y != 2026 and y != 2025):
            raise urllib.error.HTTPError(url, 404, "", {}, None)
        g = lambda yy: 1 if tag == "Revenues" else (.6 if yy == 2026 else .3)
        out = []
        for c in self.REV:
            if c == 2:   # 會計年度 9 月底結束：第三個日曆季只出現在全年數字裡
                if n is None:
                    s = [(y - 1, 3), (y, 0), (y, 1), (y, 2)]
                    out.append({"cik": c, "start": f"{y - 1}-10-01", "end": f"{y}-09-30", "val": sum(qs[(c, *x)] * g(x[0]) for x in s)})
                    continue
                if n == 2:
                    continue
            if n is not None:
                out.append({"cik": c, "start": f"{y}-{b[n][0]}", "end": f"{y}-{b[n][1]}", "val": qs[(c, y, n)] * g(y)})
        return {"data": out}

    def test_scan(self):
        m = u.scan_market(self, date(2026, 12, 27))
        self.assertEqual(m["quarter"], "2026 Q3")
        # 3 資料不一致、4 基期太小、6 為 OTC、7 超過 50 倍，都不列入；2 的本季由全年推算
        self.assertEqual([(r["ticker"], r["now"] / r["old"]) for r in m["rev"]], [("T1", 3), ("T2", 2), ("T5", 1.1)])
        self.assertEqual([r["ticker"] for r in m["gp"]], ["T1", "T2", "T5"])
        self.assertAlmostEqual(m["gp"][0]["gm"], .6)

    def test_reverse_merger_is_excluded(self):
        # 公司 2 的去年全年改用併購後主體的數字，和當時的單季加總對不起來
        real = self.json

        def fake(url):
            r = real(url)
            if "companyfacts/CIK0000000002" in url:
                r["facts"]["us-gaap"]["Revenues"]["units"]["USD"].append(
                    row("2024-10-01", "2025-09-30", 3e9, "2026-11-20", 2026, "FY", "10-K"))
            return r
        self.json = fake
        m = u.scan_market(self, date(2026, 12, 27))
        self.assertEqual([r["ticker"] for r in m["rev"]], ["T1", "T5"])

    def test_new_quarter_waits_for_enough_companies(self):
        self.assertEqual(u.frame_periods(date(2027, 2, 1))[0], "CY2025Q1")
        self.assertEqual(u.frame_periods(date(2027, 2, 1))[-4:], ["CY2027Q1", "CY2025", "CY2026", "CY2027"])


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
        with contextlib.redirect_stdout(io.StringIO()), tempfile.TemporaryDirectory() as t:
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
