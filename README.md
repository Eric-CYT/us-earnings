# 美股財報簿

追蹤美股公司的財報。網頁放在 GitHub Pages，資料由 GitHub Actions 每個交易日自動從美國證交會（SEC）抓取兩次。

- **總覽**：每家公司最新一季的營收、淨利、EPS 與年增率
- **公司頁**：歷年單季與全年數據、圖表、SEC 文件原文連結、CSV 下載
- **公司比較**：最多 6 家並排，自動對齊不同的會計年度
- **同產業**：同產業公司排名與中位數
- **公布日曆**：已公布與接下來的財報日期

## 安裝（約 10 分鐘，只需做一次）

1. 在 GitHub 按右上角 **+ → New repository**。取名（例如 `us-earnings`），選 **Public**，勾選 **Add a README file**，按 **Create repository**。
   免費帳號要用公開專案才能使用 GitHub Pages，所以網站和追蹤清單任何人都看得到。
2. 進入專案的 **Settings → Pages**，把 **Source** 改成 **GitHub Actions**。
3. 回到專案首頁，按 **Add file → Upload files**。把解壓縮後資料夾「裡面」的所有東西拖進去，按 **Commit changes**。
   - `.github` 是隱藏資料夾，一定要一起上傳。Mac 在 Finder 按 `Cmd + Shift + .` 就看得到。
   - 如果傳不上去：按 **Add file → Create new file**，檔名輸入 `.github/workflows/update.yml`，把同名檔案的內容貼進去後存檔。
4. 打開 **Actions** 分頁，等「更新財報並發布網站」變成綠色勾勾。
5. 網址是 `https://你的帳號.github.io/專案名稱/`，也會顯示在 Settings → Pages。

## 新增或移除股票

在網站總覽按「新增或移除股票」，或直接編輯 `config/watchlist.txt`，一行一檔：

```
TSM | 台積電 | 半導體
COST
```

存檔（Commit changes）後會自動更新。只有代號是必填。想讓公司出現在同一個產業比較裡，產業文字要寫得一樣。

## 選填：改用預定的財報公布日

不設定時，日曆用「去年同期公布日 + 52 週」推估。想改用預定日：

1. 到 <https://www.alphavantage.co/support/#api-key> 申請免費金鑰。
2. 專案的 **Settings → Secrets and variables → Actions → New repository secret**，名稱填 `ALPHAVANTAGE_KEY`，內容貼上金鑰。
3. 到 **Actions** 選「更新財報並發布網站」，按 **Run workflow**。

金鑰只放在 Secret，不要寫進任何檔案。

## 資料的限制

- SEC 不提供單獨的第四季數字，第四季由全年減前三季得出。EPS 用這種方式推算時會標 `*`。
- Visa、波克夏這類有多種股份的公司，EPS 可能不在 SEC 的結構化資料裡，會顯示「—」。
- 台積電這類外國公司通常只有年報有結構化數據，所以只顯示全年，並使用原申報幣別。
- 銀行等金融業沒有毛利，會留白。
- 公司剛公布業績、還沒提交 10-Q 時，日曆會先顯示已公布，數字要等 10-Q 提交後才會更新。
- 剛上市的公司歷史資料較少，年增率可能算不出來。

## 出問題時

| 狀況 | 做法 |
| --- | --- |
| Actions 在 deploy 步驟失敗 | 確認 Settings → Pages 的 Source 是 GitHub Actions，再按 Re-run all jobs |
| 「儲存資料」步驟出現 permission 錯誤 | Settings → Actions → General → Workflow permissions 選 Read and write |
| 從 SEC 抓取時出現 403 | Settings → Secrets and variables → Actions → Variables 新增 `SEC_CONTACT`，填你的 email（SEC 要求程式附聯絡方式），再重跑 |
| 某檔股票沒出現 | 網站總覽上方會列出原因，多半是代號拼錯 |

## 在自己的電腦執行

需要 Python 3.11 以上，不必安裝套件。Windows 另需 `pip install tzdata`。

```
python scripts/update.py
python -m http.server -d site
```

然後開啟 <http://localhost:8000>。資料僅供參考，不構成投資建議。
