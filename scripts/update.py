#!/usr/bin/env python3
"""從 SEC EDGAR 抓取追蹤清單內公司的財報，整理成網頁使用的 JSON。

只用 Python 標準函式庫，不需安裝套件。
環境變數：
  SEC_CONTACT        SEC 要求程式表明聯絡方式（email）。GitHub Actions 會自動帶入。
  ALPHAVANTAGE_KEY   選填。有的話，日曆會改用 Alpha Vantage 的預定公布日。
"""
import csv
import gzip
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
WATCHLIST = ROOT / "config" / "watchlist.txt"
OUT = ROOT / "site" / "data"

# ---------- 財報項目對應的 XBRL 標籤（依優先順序） ----------
FLOWS = {
    "rev": ["Revenues", "RevenuesNetOfInterestExpense",
            "RevenueFromContractWithCustomerExcludingAssessedTax",
            "RevenueFromContractWithCustomerIncludingAssessedTax",
            "SalesRevenueNet", "SalesRevenueGoodsNet", "Revenue",
            "RevenueFromContractsWithCustomers"],
    "cogs": ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold", "CostOfSales"],
    "gp": ["GrossProfit"],
    "op": ["OperatingIncomeLoss", "ProfitLossFromOperatingActivities"],
    "ni": ["NetIncomeLoss", "ProfitLossAttributableToOwnersOfParent", "ProfitLoss",
           "NetIncomeLossAvailableToCommonStockholdersBasic"],
    "rd": ["ResearchAndDevelopmentExpense",
           "ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost"],
    "cfo": ["NetCashProvidedByUsedInOperatingActivities",
            "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
            "CashFlowsFromUsedInOperatingActivities"],
    "capex": ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets",
              "PaymentsToAcquireOtherPropertyPlantAndEquipment",
              "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities"],
}
EPS = ["EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted",
       "DilutedEarningsLossPerShare", "EarningsPerShareBasic", "BasicEarningsLossPerShare"]
SHARES = ["WeightedAverageNumberOfDilutedSharesOutstanding", "AdjustedWeightedAverageShares"]
INSTANTS = {
    "assets": ["Assets"],
    "liab": ["Liabilities"],
    "liabeq": ["LiabilitiesAndStockholdersEquity", "EquityAndLiabilities"],
    "equity": ["StockholdersEquity", "EquityAttributableToOwnersOfParent",
               "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", "Equity"],
    "totaleq": ["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
                "Equity", "StockholdersEquity"],
    "cash": ["CashAndCashEquivalentsAtCarryingValue", "CashAndCashEquivalents",
             "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
             "CashAndDueFromBanks"],
}
SPLIT_RATIOS = [1.5, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 40, 50]
SPLIT_RATIOS += [1 / r for r in SPLIT_RATIOS]

# 公司改組後 SEC 會給新編號，歷史財報留在舊編號下。{新編號: [舊編號]}
PREDECESSORS = {
    2115436: [34088],  # 埃克森美孚：2026/7/1 遷冊德州，改由 ExxonMobil Holdings 申報
}

ANNUAL_FORMS = {"10-K", "10-KT", "20-F", "40-F"}
PERIODIC_FORMS = ANNUAL_FORMS | {"10-Q", "10-QT"}
SHOW_FORMS = PERIODIC_FORMS | {"8-K", "6-K"}
SHOW_FORMS |= {f + "/A" for f in SHOW_FORMS}

SIC_ZH = [
    (1000, 1099, "金屬礦業"), (3310, 3399, "金屬"), (7800, 7999, "影視娛樂"),
    (1300, 1399, "能源"), (2000, 2099, "食品飲料"), (2100, 2199, "菸草"),
    (2833, 2836, "製藥"), (2840, 2844, "日用品"), (2911, 2911, "能源"),
    (3570, 3579, "電腦硬體"), (3663, 3669, "通訊設備"), (3674, 3674, "半導體"),
    (3711, 3716, "汽車"), (3720, 3769, "航太"), (3840, 3851, "醫療器材"),
    (4510, 4513, "航空運輸"), (4810, 4899, "電信與媒體"), (4900, 4991, "公用事業"),
    (5200, 5999, "零售與電商"), (6020, 6199, "金融"), (6200, 6299, "證券與資產管理"),
    (6300, 6411, "保險"), (6798, 6798, "不動產投資信託"), (7370, 7374, "軟體與網路服務"),
    (8000, 8099, "醫療服務"),
]


def d(s):
    return date.fromisoformat(s)


def norm(t):
    return re.sub(r"[./\s]+", "-", t.strip().upper())


# ---------- 網路 ----------
class Http:
    def __init__(self, contact):
        self.ua = f"us-earnings-tracker {contact}"
        self.last = 0.0

    def get(self, url, sec=True):
        host = urllib.parse.urlsplit(url).hostname
        for attempt in range(4):
            # SEC 上限為每秒 10 次，這裡保守控制在每秒約 5 次
            time.sleep(max(0, 0.2 - (time.monotonic() - self.last)))
            self.last = time.monotonic()
            req = urllib.request.Request(url, headers={
                "User-Agent": self.ua if sec else "Mozilla/5.0",
                "Accept-Encoding": "gzip"})
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    raw = r.read()
                    if r.headers.get("Content-Encoding") == "gzip":
                        raw = gzip.decompress(raw)
                    return raw.decode("utf-8")
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    raise
                if e.code not in (403, 429, 500, 502, 503, 504) or attempt == 3:
                    raise RuntimeError(f"{host} 回應 HTTP {e.code}") from None
            except (urllib.error.URLError, TimeoutError, ConnectionError):
                if attempt == 3:
                    # 不印出完整網址，避免洩漏 API key
                    raise RuntimeError(f"無法連線到 {host}") from None
            time.sleep(2 ** (attempt + 1))

    def json(self, url):
        return json.loads(self.get(url))


# ---------- 清單 ----------
def read_watchlist(text):
    seen, out = set(), []
    for line in text.lstrip("\ufeff").splitlines():
        line = line.split("#", 1)[0].strip().replace("｜", "|")
        if not line:
            continue
        p = [x.strip() for x in line.split("|")] + ["", ""]
        for t in re.split(r"[,，、\s]+", p[0]):
            t = norm(t)
            if t and t not in seen:
                seen.add(t)
                out.append({"ticker": t, "zh": p[1], "industry": p[2]})
    return out


# ---------- XBRL 整理 ----------
def rows_for(facts, tag, per_share=False, shares=False, currency=None):
    for tax in ("us-gaap", "ifrs-full"):
        units = facts.get(tax, {}).get(tag, {}).get("units")
        if not units:
            continue
        if shares:
            return units.get("shares", [])
        suffix = "/shares" if per_share else ""
        if currency and currency + suffix in units:
            return units[currency + suffix]
    return []


def pick_currency(facts):
    """選最近仍在使用的申報幣別；同時有美元時優先美元。"""
    best = {}
    for tax in ("us-gaap", "ifrs-full"):
        for tag in FLOWS["rev"] + FLOWS["ni"] + ["Assets"]:
            for u, rows in facts.get(tax, {}).get(tag, {}).get("units", {}).items():
                if re.fullmatch(r"[A-Z]{3}", u) and rows:
                    best[u] = max(best.get(u, ""), max(r["end"] for r in rows))
    if not best:
        return "USD"
    newest = max(best.values())
    if "USD" in best and (d(newest) - d(best["USD"])).days < 200:
        return "USD"
    return max(best, key=best.get)


def find_splits(share_rows, eps_rows=()):
    """同一期間的加權股數（或 EPS）前後兩次申報差了整數倍，代表中間發生股票分割。
    回傳 [(生效後首次申報日, 倍數)]。"""
    hits = []
    for rows, is_eps in ((share_rows, False), (eps_rows, True)):
        by = {}
        for r in rows:
            if r.get("start") and r["val"]:
                by.setdefault((r["start"], r["end"]), []).append((r["filed"], r["val"]))
        for lst in by.values():
            lst.sort()
            for (f1, v1), (f2, v2) in zip(lst, lst[1:]):
                if f1 == f2 or v1 * v2 <= 0:
                    continue
                if is_eps and min(abs(v1), abs(v2)) < 0.5:
                    continue  # 數字太小，四捨五入誤差會誤判
                q = v1 / v2 if is_eps else v2 / v1
                ratio = next((x for x in SPLIT_RATIOS if abs(q / x - 1) < 0.02), None)
                if ratio:
                    hits.append((f1, f2, ratio, is_eps))
    merged = []  # [下界, 上界, 倍數, 股數證據數, EPS 證據數]
    for lo, hi, ratio, is_eps in sorted(hits, key=lambda x: x[1]):
        for m in merged:
            if m[2] == ratio and max(m[0], lo) < min(m[1], hi):
                m[0], m[1] = max(m[0], lo), min(m[1], hi)
                break
        else:
            m = [lo, hi, ratio, 0, 0]
            merged.append(m)
        m[4 if is_eps else 3] += 1
    # 只有 EPS 的證據時至少要兩筆，避免把一般重編誤認成分割
    return [(m[1], m[2]) for m in merged if m[3] or m[4] >= 2]


def split_factor(filed, splits):
    f = 1.0
    for hi, ratio in splits:
        if filed < hi:
            f *= ratio
    return f


def latest_flow(rows, adjust=None):
    out = {}
    for r in sorted(rows, key=lambda r: r["filed"]):
        if r.get("start"):
            if r.get("form", "").startswith("10-Q") and (d(r["end"]) - d(r["start"])).days > 300:
                continue  # 有些公司（如亞馬遜）在季報附上近 12 個月合計，不是會計年度
            v = r["val"]
            out[(r["start"], r["end"])] = adjust(v, r["filed"]) if adjust else v
    return out


def to_periods(flow, backward=False):
    """把 {(起,迄): 值} 拆成單季與全年。
    10-K 沒有單獨的第四季、現金流量表只有累計數，所以用累計數相減求單季。"""
    q, a, derived = {}, {}, set()
    items = [(d(s), d(e), v) for (s, e), v in flow.items()]
    for s, e, v in items:
        n = (e - s).days + 1
        if 80 <= n <= 101:
            q[e] = v
        elif 350 <= n <= 380:
            a[e] = v
    for s, e, v in items:
        if (e - s).days + 1 <= 101 or (e - s).days > 380 or e in q:
            continue
        for s2, e2, v2 in items:
            if abs((s2 - s).days) <= 4 and 80 <= (e - e2).days <= 101:
                q[e] = v - v2
                derived.add(e)
                break
    if backward:
        # 剛上市的公司只有「上半年」與「第二季」，相減可得第一季
        for s, e, v in items:
            if not 165 <= (e - s).days + 1 <= 195:
                continue
            for s2, e2, v2 in items:
                n = (s2 - s).days
                if e2 == e and 80 <= n <= 101 and near(q, s2 - timedelta(days=1)) is None:
                    q[s2 - timedelta(days=1)] = v - v2
                    break
    return q, a, derived


def fill_q4(q, a):
    """有些公司（如摩根大通）年報與季報用不同標籤，無法用累計數相減，
    改用「全年 − 前三季」。結果與前三季差距過大時視為口徑不同，不採用。"""
    for e, total in a.items():
        if near(q, e) is not None:
            continue
        prev = [v for k, v in q.items() if 60 < (e - k).days < 300]
        if len(prev) == 3:
            v, avg = total - sum(prev), sum(prev) / 3
            if avg > 0 and 0.4 * avg <= v <= 2.5 * avg:
                q[e] = v


def near(dct, end, tol=6):
    if end in dct:
        return dct[end]
    c = [k for k in dct if abs((k - end).days) <= tol]
    return dct[min(c, key=lambda k: abs((k - end).days))] if c else None


def calendar_quarter(end):
    m = end - timedelta(days=45)
    return f"{m.year}Q{(m.month - 1) // 3 + 1}"


def quarter_index(end):
    m = end - timedelta(days=45)
    return m.year * 4 + (m.month - 1) // 3


def fiscal_labels(facts, currency):
    """回傳函式：期末日 -> (財年, 季)。
    以最早申報該期間的文件為準，再用前後兩年的多數決，修正 SEC 資料中個別標錯的年度。"""
    first = {}
    for tag in FLOWS["ni"] + FLOWS["rev"] + FLOWS["cfo"]:
        for r in rows_for(facts, tag, currency=currency):
            if not r.get("start") or not r.get("fy") or r.get("form", "").split("/")[0] not in PERIODIC_FORMS:
                continue
            e, fp = d(r["end"]), r.get("fp")
            if (d(r["filed"]) - e).days > 200 or fp not in ("Q1", "Q2", "Q3", "FY"):
                continue
            if e not in first or r["filed"] < first[e][0]:
                n = 3 if fp == "FY" else int(fp[1]) - 1
                first[e] = (r["filed"], r["fy"] * 4 + n - quarter_index(e))

    def label(end):
        votes = {}
        for window in (730, 10 ** 6):
            for e, (_, off) in first.items():
                if abs((e - end).days) <= window:
                    votes[off] = votes.get(off, 0) + 1
            if votes:
                fy, n = divmod(quarter_index(end) + max(votes, key=votes.get), 4)
                return fy, n + 1
        return None
    return label


def build_financials(facts):
    cur = pick_currency(facts)
    fq, fa = {}, {}
    for key, tags in FLOWS.items():
        fq[key], fa[key] = {}, {}
        for tag in tags:
            q, a, _ = to_periods(latest_flow(rows_for(facts, tag, currency=cur)), backward=True)
            for src, dst in ((q, fq[key]), (a, fa[key])):
                for e, v in src.items():
                    if near(dst, e) is None:
                        dst[e] = v
        fill_q4(fq[key], fa[key])

    share_rows = [r for t in SHARES for r in rows_for(facts, t, shares=True)]
    splits = find_splits(share_rows, rows_for(facts, EPS[0], per_share=True, currency=cur))
    fq["eps"], fa["eps"], eps_derived = {}, {}, set()
    for tag in EPS:
        rows = rows_for(facts, tag, per_share=True, currency=cur)
        q, a, der = to_periods(latest_flow(rows, lambda v, f: v / split_factor(f, splits)))
        for e, v in q.items():
            if near(fq["eps"], e) is None:
                fq["eps"][e] = v
                if e in der:
                    eps_derived.add(e)
        for e, v in a.items():
            if near(fa["eps"], e) is None:
                fa["eps"][e] = v

    inst = {}
    for key, tags in INSTANTS.items():
        inst[key] = {}
        for tag in tags:
            tmp = {}
            for r in sorted(rows_for(facts, tag, currency=cur), key=lambda r: r["filed"]):
                if not r.get("start"):
                    tmp[d(r["end"])] = r["val"]
            for e, v in tmp.items():
                inst[key].setdefault(e, v)

    labels = fiscal_labels(facts, cur)

    def assemble(src, annual):
        ends = []
        for e in sorted(set(src["rev"]) | set(src["ni"])):
            if not ends or (e - ends[-1]).days > 6:
                ends.append(e)
        out = []
        for e in ends:
            g = {k: near(v, e) for k, v in src.items()}
            b = {k: near(v, e) for k, v in inst.items()}
            if g["gp"] is None and g["rev"] is not None and g["cogs"] is not None:
                g["gp"] = g["rev"] - g["cogs"]
            if b["liab"] is None and b["liabeq"] is not None and b["totaleq"] is not None:
                b["liab"] = b["liabeq"] - b["totaleq"]
            fcf = g["cfo"] - g["capex"] if g["cfo"] is not None and g["capex"] is not None else None
            lab = labels(e)
            if not lab:
                label = f"{e.year}/{e.month:02d} 止"
            else:
                label = f"FY{lab[0]}" if annual else f"FY{lab[0]} Q{lab[1]}"
            row = {"end": e.isoformat(), "label": label,
                   "cal": str((e - timedelta(days=182)).year) if annual else calendar_quarter(e)}
            for k in ("rev", "gp", "op", "ni", "rd", "cfo", "capex"):
                row[k] = g[k]
            row["fcf"] = fcf
            row["eps"] = round(g["eps"], 2) if g["eps"] is not None else None
            if not annual and any(abs((x - e).days) <= 6 for x in eps_derived):
                row["epsCalc"] = True
            for k in ("assets", "liab", "equity", "cash"):
                row[k] = b[k]
            out.append(row)
        return out

    return {"currency": cur, "quarters": assemble(fq, False)[-40:], "annual": assemble(fa, True)[-15:]}


# ---------- 申報文件與公布日 ----------
def filing_rows(block):
    keys = ("accessionNumber", "filingDate", "reportDate", "form", "items", "primaryDocument")
    n = len(block.get("accessionNumber", []))
    cols = [block.get(k) or [""] * n for k in keys]
    return [dict(zip(keys, r)) for r in zip(*cols)]


def collect_filings(sub, http=None):
    rows = filing_rows(sub["filings"]["recent"])
    # 大型銀行的文件太多，「最近」只涵蓋約一年，需要再往前翻
    for extra in (sub["filings"].get("files") or [])[:3]:
        if sum(r["form"] in PERIODIC_FORMS for r in rows) >= 6 or http is None:
            break
        rows += filing_rows(http.json("https://data.sec.gov/submissions/" + extra["name"]))
    return [r for r in rows if r["form"] in SHOW_FORMS]


def doc_url(cik, r):
    acc = r["accessionNumber"].replace("-", "")
    return f"https://www.sec.gov/Archives/edgar/data/{int(r.get("cik") or cik)}/{acc}/{r['primaryDocument']}"


def is_release(r):
    return r["form"] == "8-K" and "2.02" in [x.strip() for x in r["items"].split(",")]


def announcements(filings, cik):
    """每期財報的實際公布日：優先用 8-K 第 2.02 項（公布業績），沒有才用財報提交日。"""
    rel = sorted((r for r in filings if is_release(r)), key=lambda r: r["filingDate"])
    out, seen = [], set()
    for f in sorted((f for f in filings if f["form"] in PERIODIC_FORMS and f["reportDate"]),
                    key=lambda f: f["filingDate"]):
        if f["reportDate"] in seen:
            continue
        seen.add(f["reportDate"])
        limit = (d(f["filingDate"]) + timedelta(days=1)).isoformat()
        c = [r for r in rel if f["reportDate"] < r["filingDate"] <= limit]
        src = c[-1] if c else f
        out.append({"end": f["reportDate"], "date": src["filingDate"], "url": doc_url(cik, src),
                    "annual": f["form"] in ANNUAL_FORMS})
    return sorted(out, key=lambda x: x["end"])


def estimate_next(ann, filings, cik, today):
    """用去年同期公布日 + 52 週推估下次公布日。回傳 (含已公布未交 10-Q 的清單, 下次)。"""
    ann = list(ann)
    if not ann:
        return ann, None
    annual_only = all(a["annual"] for a in ann)
    rel = sorted((r for r in filings if is_release(r)), key=lambda r: r["filingDate"])
    for _ in range(2):
        last = ann[-1]
        e0, a0 = d(last["end"]), d(last["date"])
        step = 365 if annual_only else 91
        prior = [a for a in ann if abs((e0 - d(a["end"])).days - (365 - step)) <= 12] if not annual_only else [last]
        if prior:
            est, end = d(prior[-1]["date"]) + timedelta(days=364), d(prior[-1]["end"]) + timedelta(days=365)
        else:
            end = e0 + timedelta(days=step)
            est = end + (a0 - e0)
        done = [r for r in rel if d(r["filingDate"]) > a0 + timedelta(days=20)
                and d(r["filingDate"]) > end and abs((d(r["filingDate"]) - est).days) <= 12]
        if not done:
            break
        ann.append({"end": end.isoformat(), "date": done[-1]["filingDate"],
                    "url": doc_url(cik, done[-1]), "annual": False, "pending": True})
    # 太久沒交財報（下市、停止申報）就不再推估
    if (today - est).days > 120:
        return ann, None
    return ann, {"date": est.isoformat(), "kind": "estimated", "period": end.isoformat()[:7],
                 "overdue": est < today}


def parse_av_calendar(text, today):
    out = {}
    if not text.lstrip("\ufeff").lower().startswith("symbol"):
        raise RuntimeError("Alpha Vantage 沒有回傳日曆，請檢查 API key 或稍後再試")
    for r in csv.DictReader(io.StringIO(text.lstrip("\ufeff"))):
        t, dt = norm(r["symbol"]), r["reportDate"]
        if dt >= today.isoformat() and (t not in out or dt < out[t]["date"]):
            try:
                est = float(r.get("estimate") or "")
            except ValueError:
                est = None
            out[t] = {"date": dt, "kind": "scheduled",
                      "period": (r.get("fiscalDateEnding") or "")[:7], "epsEst": est}
    return out


def industry_name(sic, desc):
    try:
        n = int(sic)
    except (TypeError, ValueError):
        return "未分類"
    return next((z for lo, hi, z in SIC_ZH if lo <= n <= hi), (desc or "未分類").strip())


# ---------- 全市場成長排行 ----------
SCAN_REV = ["Revenues", "RevenuesNetOfInterestExpense",
            "RevenueFromContractWithCustomerExcludingAssessedTax",
            "RevenueFromContractWithCustomerIncludingAssessedTax"]
MIN_REV, MIN_GP = 1e8, 3e7   # 去年同期至少 1 億美元營收、3 千萬美元毛利，排除基期太小的公司
MAX_GROWTH = 50              # 超過 50 倍幾乎都是申報單位錯誤


def frame_periods(today):
    """最近 9 個日曆季與 3 個年度。季 = 年*4+季序(0-3)。"""
    q = today.year * 4 + (today.month - 1) // 3
    return [f"CY{i // 4}Q{i % 4 + 1}" for i in range(q - 8, q + 1)] + [f"CY{today.year - i}" for i in (2, 1, 0)]


def load_frames(http, tag, periods):
    """回傳 {cik: {日曆季: 金額}}。10-K 沒有單獨第四季，用全年減其餘三季。"""
    flows = {}
    for p in periods:
        try:
            data = http.json(f"https://data.sec.gov/api/xbrl/frames/us-gaap/{tag}/USD/{p}.json")["data"]
        except urllib.error.HTTPError:
            continue  # 該期間還沒有公司使用這個項目
        for r in data:
            flows.setdefault(r["cik"], {})[(r["start"], r["end"])] = r["val"]
    out = {}
    for cik, flow in flows.items():
        q, a, _ = to_periods(flow)
        for e, total in a.items():
            prev = [v for k, v in q.items() if 60 < (e - k).days < 300]
            if near(q, e) is None and len(prev) == 3:
                q[e] = total - sum(prev)
        out[cik] = {quarter_index(e): v for e, v in q.items()}
    return out


def growth_table(sources, floor):
    """sources 依優先順序；同一家公司的兩期必須來自同一個項目，避免口徑不同。
    回傳 {季: {cik: (本季, 去年同期)}}。"""
    out = {}
    for src in sources:
        for cik, vals in src.items():
            for q, v in vals.items():
                old = vals.get(q - 4)
                if old is not None and old >= floor and cik not in out.get(q, {}):
                    out.setdefault(q, {})[cik] = (v, old)
    return out


def load_listing(http):
    return http.json("https://www.sec.gov/files/company_tickers_exchange.json")["data"]


def scan_market(http, today, listing=None):
    listed = {}
    for cik, name, ticker, exch in listing or load_listing(http):
        if exch and exch != "OTC":
            listed.setdefault(int(cik), (norm(ticker), name))
    periods = frame_periods(today)
    rev_src = [load_frames(http, t, periods) for t in SCAN_REV]
    gp = load_frames(http, "GrossProfit", periods)
    cost = load_frames(http, "CostOfRevenue", periods)
    calc = {}
    for cik, c in cost.items():
        src = next((s[cik] for s in rev_src if cik in s), {})
        calc[cik] = {q: src[q] - v for q, v in c.items() if q in src}
    rev_t = {q: {c: v for c, v in t.items() if c in listed}
             for q, t in growth_table(rev_src, MIN_REV).items()}
    gp_t = growth_table([gp, calc], MIN_GP)
    if not rev_t:
        raise RuntimeError("SEC 沒有回傳全市場資料")
    # 財報季剛開始時最新一季的公司還很少，等達到六成才換季
    most = max(len(t) for t in rev_t.values())
    quarter = max(q for q, t in rev_t.items() if len(t) >= 0.6 * most)
    revs = rev_t[quarter]
    gps = {c: v for c, v in gp_t.get(quarter, {}).items() if c in revs and v[0] <= revs[c][0] * 1.001}

    cache = {}

    def verify(cik, key, pair):
        """用這家公司的完整申報資料再算一次，兩邊一致才列入。"""
        if cik not in cache:
            facts = http.json(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json").get("facts", {})
            cache[cik] = build_financials(facts)
        fin = cache[cik]
        rows = {quarter_index(d(r["end"])): r for r in fin["quarters"]}
        now, old = rows.get(quarter), rows.get(quarter - 4)
        if not now or not old or now[key] is None or not old[key]:
            return None
        if abs(now[key] - pair[0]) > abs(pair[0]) * .02 or abs(old[key] - pair[1]) > abs(pair[1]) * .02:
            return None
        # 四季加總要等於全年。反向併購（如 FuboTV 併入 Hulu Live）後全年會改用新主體的數字，
        # 但舊的單季仍是併購前的公司，拿來比較會高估成長
        for y in fin["annual"]:
            q = quarter_index(d(y["end"]))
            if quarter - 8 < q <= quarter and y[key]:
                four = [rows.get(q - i, {}).get(key) for i in range(4)]
                if None not in four and abs(sum(four) - y[key]) > abs(y[key]) * .05:
                    return None
        return now, old

    def top(table, key):
        rows = []
        order = sorted(table, key=lambda c: table[c][0] / table[c][1], reverse=True)
        for cik in [c for c in order if table[c][0] / table[c][1] < MAX_GROWTH][:30]:
            try:
                ok = verify(cik, key, table[cik])
            except Exception as e:
                print(f"排行略過 {listed[cik][0]}：{e}")
                continue
            if not ok:
                continue
            now, old = ok
            sub = http.json(f"https://data.sec.gov/submissions/CIK{cik:010d}.json")
            row = {"ticker": listed[cik][0], "name": listed[cik][1], "cik": cik, "end": now["end"],
                   "industry": industry_name(sub.get("sic"), sub.get("sicDescription")),
                   "now": now[key], "old": old[key]}
            if key == "gp" and now["rev"] and old["rev"]:
                row["gm"], row["gmOld"] = now["gp"] / now["rev"], old["gp"] / old["rev"]
            rows.append(row)
            if len(rows) == 5:
                break
        return rows

    return {"quarter": f"{quarter // 4} Q{quarter % 4 + 1}", "count": len(revs), "gpCount": len(gps),
            "minRev": MIN_REV, "minGp": MIN_GP, "rev": top(revs, "rev"), "gp": top(gps, "gp"),
            "updated": datetime.now(timezone.utc).isoformat(timespec="seconds")}


# ---------- 主流程 ----------
def merge_facts(new, old):
    """把舊編號的財務數據併入新編號。"""
    for tax, tags in old.items():
        for tag, body in tags.items():
            units = new.setdefault(tax, {}).setdefault(tag, {}).setdefault("units", {})
            for u, rows in body.get("units", {}).items():
                units[u] = rows + units.get(u, [])
    return new


def build_company(w, cik, http, today):
    c10 = f"{cik:010d}"
    sub = http.json(f"https://data.sec.gov/submissions/CIK{c10}.json")
    note = None
    try:
        facts = http.json(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{c10}.json").get("facts", {})
    except urllib.error.HTTPError:
        facts, note = {}, "SEC 尚無這家公司的結構化財務數據，只列出申報文件。"
    filings = collect_filings(sub, http)
    for old in PREDECESSORS.get(cik, []):
        o10 = f"{old:010d}"
        merge_facts(facts, http.json(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{o10}.json").get("facts", {}))
        seen = {r["accessionNumber"] for r in filings}
        old_sub = http.json(f"https://data.sec.gov/submissions/CIK{o10}.json")
        filings += [{**r, "cik": old} for r in collect_filings(old_sub, http) if r["accessionNumber"] not in seen]
    fin = build_financials(facts)
    ann, nxt = estimate_next(announcements(filings, cik), filings, cik, today)
    filings.sort(key=lambda r: r["filingDate"], reverse=True)
    name = sub.get("name", w["ticker"])
    return {
        "ticker": w["ticker"], "zh": w["zh"], "name": name, "cik": cik,
        "industry": w["industry"] or industry_name(sub.get("sic"), sub.get("sicDescription")),
        "currency": fin["currency"], "note": note, "next": nxt,
        "past": ann[-12:], "quarters": fin["quarters"], "annual": fin["annual"],
        "filings": [{"form": r["form"], "date": r["filingDate"], "period": r["reportDate"],
                     "items": r["items"], "url": doc_url(cik, r)} for r in filings[:120]],
        "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def write_json(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(path)


def main(http=None, watch_path=WATCHLIST, out=OUT, today=None):
    today = today or datetime.now(ZoneInfo("America/New_York")).date()
    http = http or Http(os.environ.get("SEC_CONTACT") or "anonymous@example.com")
    watch = read_watchlist(watch_path.read_text(encoding="utf-8"))
    if not watch:
        print("::error::追蹤清單是空的，請在 config/watchlist.txt 加入股票代號")
        return 1
    tick = http.json("https://www.sec.gov/files/company_tickers.json")
    ciks = {norm(v["ticker"]): int(v["cik_str"]) for v in tick.values()}

    av, warnings = {}, []
    key = os.environ.get("ALPHAVANTAGE_KEY", "").strip()
    if key:
        try:
            q = urllib.parse.urlencode({"function": "EARNINGS_CALENDAR", "horizon": "3month", "apikey": key})
            av = parse_av_calendar(http.get("https://www.alphavantage.co/query?" + q, sec=False), today)
        except Exception as e:  # 日曆是附加功能，失敗時退回推估
            warnings.append(f"預定公布日暫時抓不到，日曆改用推估日期。（{e}）")

    companies, ok = [], 0
    for w in watch:
        t = w["ticker"]
        path = out / "company" / f"{t}.json"
        if t not in ciks:
            warnings.append(f"SEC 找不到代號 {t}，請檢查 config/watchlist.txt 的拼法。")
            continue
        try:
            c = build_company(w, ciks[t], http, today)
            ok += 1
            print(f"{t}: {len(c['quarters'])} 季, {len(c['annual'])} 年, {len(c['filings'])} 份文件")
        except Exception as e:
            print(f"::warning::{t} 更新失敗：{type(e).__name__} {e}")
            if not path.exists():
                warnings.append(f"{t} 這次抓取失敗，下次更新會再試。")
                continue
            c = json.loads(path.read_text(encoding="utf-8"))
            c["zh"], c["industry"] = w["zh"], w["industry"] or c["industry"]
            warnings.append(f"{t} 這次抓取失敗，顯示的是 {c['updated'][:10]} 的資料。")
        if t in av:
            c["next"] = av[t]
        write_json(path, c)
        companies.append({**{k: v for k, v in c.items() if k != "filings"},
                          "quarters": c["quarters"][-24:], "annual": c["annual"][-10:]})
    if not ok:
        print("::error::所有公司都抓取失敗，保留原本的資料。請稍後重新執行。")
        return 1
    keep = {w["ticker"] for w in watch}
    for p in (out / "company").glob("*.json"):
        if p.stem not in keep:
            p.unlink()
    for m in warnings:
        print("::warning::" + m)
    write_json(out / "index.json", {
        "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "repo": os.environ.get("GITHUB_REPOSITORY", ""),
        "branch": os.environ.get("GITHUB_REF_NAME", "main"),
        "scheduled": bool(av), "warnings": warnings, "companies": companies})
    try:  # 附加功能，失敗時保留上次的排行，不影響其他資料
        listing = load_listing(http)
        # 網頁「管理清單」搜尋用的代號表
        write_json(out / "tickers.json", [[norm(t), n] for _, n, t, x in listing if x and x != "OTC"])
        m = scan_market(http, today, listing)
        write_json(out / "market.json", m)
        print(f"全市場排行：{m['quarter']}，掃描 {m['count']} 家，"
              f"營收 {[r['ticker'] for r in m['rev']]}，毛利 {[r['ticker'] for r in m['gp']]}")
    except Exception as e:
        print(f"::warning::全市場排行更新失敗，保留上次結果：{type(e).__name__} {e}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
