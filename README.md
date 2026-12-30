# 趨勢爬蟲

每天自動從公開資料找出「實質很強、但還沒被擠滿」的美股小型股，以及 SEC 上正在募資的 Reg CF 新創，整理成一個私人 dashboard。

它產出的是**研究線索，不是投資建議**，也不預測股價。

LINE 個人研究助理的指令、免費額度、AI 選配設定與部署步驟，請看 [LINE Bot 操作與部署](LINE_BOT.md)。

```
GitHub Actions（每個交易日收盤後）
   ├─ Massive           價量         ┐
   ├─ SEC companyfacts  財報         │
   ├─ Hacker News API   社群關注度   ├─ 計分 ─▶ Supabase ─▶ docs/ 靜態頁（GitHub Pages）
   └─ SEC EDGAR Form C  Reg CF 募資案 ┘
```

## 設定（約 20 分鐘）

**1. Supabase**
1. 建一個專案，打開 SQL Editor，貼上 `supabase/schema.sql` 執行。
2. Project Settings → API，記下 Project URL、`anon` key、`service_role` key。
3. Authentication 裡關掉「Allow new users to sign up」（選單名稱隨版本略有不同，在 Sign In / Providers 一帶）。
4. Authentication → Users → Add user，建立你自己的 Email。

**2. GitHub**
1. 把整個資料夾推到一個 repo。
2. Settings → Secrets and variables → Actions，新增以下 secret：
   - `SUPABASE_URL`：Project URL
   - `SUPABASE_SERVICE_KEY`：service_role key（只放這裡，永遠不要放進網頁）
   - `MASSIVE_API_KEY`：Massive 價格 API 金鑰
   - `SEC_USER_AGENT`：`你的名字 你的信箱@example.com`（SEC 規定要留聯絡方式，否則會擋）
3. Settings → Pages，Source 選 Deploy from a branch，資料夾選 `/docs`。

**3. 前端**
編輯 `docs/config.js`，填入 Project URL 和 **anon** key。到 Supabase → Authentication → URL Configuration，把 Site URL 設成你的 GitHub Pages 網址（登入連結才會導回來）。

**4. 第一次執行**
GitHub → Actions → daily-crawl → Run workflow，勾選 `full_refresh`。第一次會建立約 400 個日曆日的價格快取，並更新候選股財報；免費 API 的請求間隔至少 13 秒，初次價格載入約需一小時，財報另計。後續只抓缺少的價格日期與到期財報。

跑完打開 Pages 網址，輸入 Email，點信裡的連結登入。

## 分數怎麼算

```
分數 = 100 × 幾何平均(成長, 驗證, 進場) × (1 − 0.6 × 擁擠)
```

| 項目 | 看什麼 | 來源 |
|---|---|---|
| 成長 | 營收年增、6 個月相對 SPY 的強度（都用當天全體的百分位） | Massive、SEC |
| 驗證 | 連續幾季營收季增、毛利率；金融業改用淨利率 | SEC |
| 進場 | 日均成交額、市值落在小資金買得到的範圍 | Massive、SEC |
| 擁擠 | Hacker News 近 30 天提及與日均成交額。**越高越被扣分** | Massive、HN |

用幾何平均（相乘）是刻意的：任何一項接近零，總分就接近零，對應「要嘛各方面都成立，要嘛不值得看」。

通過市值、成交量、資料完整度門檻、分數最高的前 150 檔進**主榜**，其餘進**觀察清單**。風險標記（現金跑道短、虧損深、負債高、股本稀釋、成交薄、市值極小、已擁擠、資料不足）不影響分數，只提醒你。

所有門檻與權重都在 `crawler/config.py`，不用動其他程式。

## 日常維運

- **掛掉會通知你**：任何階段失敗，Actions 會開一個 `crawler-failure` issue；頁面頂端也會在資料超過 4 天沒更新時出現警示。
- **排程不會被停用**：每週一自動 commit 一次心跳檔（GitHub 對久無活動的 repo 會暫停排程，規則請以官方文件為準）。
- **資料庫大小**：`signals`、`scores` 與發布紀錄持續累積；全市場價格快取只保留最近 400 個日曆日。請監看實際儲存用量，勿直接刪除歷史評分。
- **換自己的股票池**：放一個 `universe.csv`（欄位 `ticker,name,cik`；SEC 基本面需要 CIK），把 `UNIVERSE_SOURCE` 設成 `csv`。
- **本機試跑**：`pip install -r crawler/requirements.txt`，設好環境變數後 `python -m crawler.run --only public --dry-run`（不寫資料庫，仍會呼叫外部資料來源）。測試：`python -m pytest -q`。

## 成績單的三個檢查

- **扣成本後超額**：假設每份榜單買進、到期全賣。台股來回 0.585%（手續費無折扣＋證交稅），美股 0.2%（粗估價差，不是實測）。
- **隨機對照**：同一天從主榜隨機抽相同檔數 1,000 次，看前 20 名贏過多少比例；50% 等於沒有選股能力。上線前先執行 `supabase/migrations/20261224_report_random_control.sql`；沒執行時這一行不顯示，其他照常。
- **不重疊榜單數**：相鄰榜單高度重疊，這個數字才接近真正的獨立樣本數。

（台股回測已於 2026-12-24 停用：需要多年歷史，沒有開放授權來源；舊結果保留。）候選因子先登記在 `HYPOTHESES.md` 再跑回測（Actions → backtest，結果在 `backtest/results/tw_candidates.json`）。

## 累積 8 週後：第一次回測

這個工具有沒有用，要靠歷史快照回答。看「分數越高的那一群，之後 4 週的右尾（最好的那幾檔）有沒有比較厚」，而不是平均報酬：

```sql
with base as (
  select sc.ticker, sc.as_of, sc.board,
         ntile(10) over (partition by sc.as_of, sc.board order by sc.score desc) as decile,
         sg.price as p0
  from scores sc join signals sg using (ticker, as_of)
), fwd as (
  select b.*, f.price as p1
  from base b
  join lateral (
    select price from signals s2
    where s2.ticker = b.ticker and s2.as_of >= b.as_of + 28
    order by s2.as_of limit 1
  ) f on true
)
select board, decile, count(*) as n,
       round(avg(p1 / p0 - 1)::numeric, 4) as avg_ret,
       round(percentile_cont(0.9) within group (order by p1 / p0 - 1)::numeric, 4) as p90_ret,
       round(max(p1 / p0 - 1)::numeric, 4) as best
from fwd group by 1, 2 order by 1, 2;
```

解讀時要小心：樣本短、雜訊大；下市的股票之後沒有價格，會被這個查詢排除，讓結果偏樂觀（存活者偏誤）。

## 現有專案升級（2026-10-18）

這次更新以 GitHub 版本 `5707b08` 為基底，保留台股、金融業淨利率評分、主榜 150 檔限制、大戶訊號、自選筆記、Form C-U、LINE、Telegram 與估值回測。

1. 在部署新版爬蟲前，執行 `supabase/migrations/20261018_reliable_publication.sql`。這份遷移已包含金融業淨利率欄位；若已執行較早版本，只需另執行 `supabase/migrations/20261018_usability_profit_margin.sql`，補上前台所需的 `latest_board.profit_margin`。`schema.sql` 是完整安裝用。升級保留既有歷史與讀取權限。
2. 部署更新分支，確認 Actions Secrets 已設定。價格來源固定為 `massive`，基本面仍使用 SEC。
3. 手動執行 `daily-crawl`，`only=public`。舊的調整價快取會逐日重建為原始價快取；原始價在讀取時統一套用分割事件。中斷後可續跑，不必再次勾選 `full_refresh`。
4. 確認 `crawl_runs.stats.public.published=true`、`batch_id` 存在，且 `latest_board` 的筆數與該批次 `row_count` 相符，再恢復例行排程。`partial` 可能已有完整發布，但有來源缺漏，請檢查 `warnings`。

遷移後，`latest_board` 預設只顯示完整發布的批次。首次新版發布完成前榜單會暫時為空，舊歷史仍保留，因此請把遷移與首次執行安排在同一次維護時段。新版價格快取也供績效報表使用；若重建尚未完成，報表會保留上一次結果並回報警告。

若需要在首次重建期間保留舊榜單，可在可靠發布遷移的支援結構與函式建立後，執行 `supabase/migrations/20261019_first_publication_cutover.sql` 再部署前端。此過渡視圖明確標示 `legacy-unverified`，研究雷達將這些列歸入「資料待補」。首個完整發布交易成功時會自動改用新版批次，之後不再回退舊榜單；不需要額外手動切換。所有讀取仍受原本 RLS 限制。

- **完整發布**：先上傳暫存列，再由資料庫交易一次發布。上傳不完整或驗證失敗不影響上一份完整榜單；同日重跑會替換當天股票池。
- **基本面期限**：7 天到期重抓，超過 21 天不再參與評分；期限內沿用舊資料會顯示標記。`FULL_REFRESH=1` 會真正重抓尚未到期的資料。
- **Hacker News 快取**：成功查詢（包括零筆）保存 24 小時；查詢失敗不當成零筆，也不快取。
- **可追溯性**：發布紀錄保存評分版本、程式雜湊、設定、股票池與來源狀態，原始評分欄位與來源日期存入 `signals`。
- **前端**：各來源獨立載入、可重新載入，顯示來源日期與缺漏，並防止跨批次分頁混用。
- **操作與市場切換**：登入寄送期間防止重複提交，斷線後可重試；台股連結、日期與來源使用台股資料；成績單忽略切換前的延遲回應；鍵盤可進入筆記並返回原列。
- **篩選與手機版**：保留美股、台股與募資條件。手機將進階篩選與資料來源說明收合，顯示已套用的條件數量；重要錯誤仍直接呈現。「條件組名稱」可將目前美股篩選存為按鈕，僅儲存在此瀏覽器，最多保留 8 組。

## 研究雷達與研究卡（2026-10-18）

美股與台股頁籤新增「研究雷達」。它用可解釋的經營線索整理研究順序，獨立於原總分與擁擠度：

- **優先研究**：至少兩項線索，且沒有已知重大風險、日期過期或必要資料缺漏。台股看實際月營收持續成長、三個月合計年增加速與股價相對落後；美股看營收持續成長及股價相對落後。美股沒有足夠資料判斷經營加速，介面不會宣稱已確認轉折。
- **風險待查／資料待補**：現金跑道、負債、稀釋等風險與資料缺漏不會被高分掩蓋。條件與門檻可在頁面展開查看；它們尚未經報酬回測驗證，也不代表買進訊號。
- **私人研究卡**：分別保存論點、護城河假設、市場預期差、支持及反面證據、失效條件、下一步與驗證日期。證據欄請填原文連結、文件日期及段落。需要登入；資料庫按使用者和市場隔離，原自選筆記不變。按「儲存研究卡」才寫入；失敗可重試，未儲存草稿只保留於本次頁面，不寫入瀏覽器長期儲存。
- **我的研究**：顯示同市場已儲存的研究卡（最多 200 張），到期項目優先。即使離開當期榜單仍可更新；已標記「論點不成立」的不再顯示到期提示。此功能不寄送外部訊息。

台股爬蟲保存 18 個月歷史月營收（上市、上櫃分開）。近三個月年增是當期合計除以上年同期合計；加速是近三個月年增減去前三個月年增，單位為百分點。連續成長月數遇到缺月、非正成長或不可計算的基期即停止，不用累計年增推測。缺月不填零、零基期不產生無限成長；歷史不足六個月或月份過期的公司轉入觀察清單。評分版本為 `tw-revenue-v3`，介面僅比較相同版本的歷史分數，不把與舊版的分數差解讀為經營改善。

每次把開放資料的最新月份併入已存的歷史；寫入失敗會讓工作標示失敗，但已取得的資料仍保存。歷史月份可能事後修正，`revenue_observed_at` 是取得時間，不能當作歷史公開時間；本次不把補抓歷史用於宣稱無前視偏誤的回測。毛利率、現金流趨勢、估值情境及護城河仍需另行核實。

### 部署順序

1. **既有安裝**：確認原本台股 schema 已安裝，先執行 `supabase/migrations/20261018_research_radar.sql`；這份新增遷移不清除原資料、不變更股票資料的既有讀取權限。尚未完成可靠發布升級的專案，先依上一節完成該升級。
2. **全新安裝**：依序執行最新 `supabase/schema.sql` 與 `supabase/schema_tw.sql`，已包含本次新增結構。
3. 部署整份前端（包含新 `docs/research.js`）與爬蟲，再手動執行 `tw-crawl`；部署驗證時保留 `send_digest=false`，不發送摘要。未遷移時爬蟲會先停止，避免長時間抓取後才發現缺表。
4. 檢查 `tw_latest_board.scoring_version`、營收月份及歷史完整度，並以兩個帳號確認研究卡隔離。舊台股資料在新爬蟲完成前會標示為代理指標，研究雷達不將其列為已驗證的連續成長。

2026-10-19 已完成正式 Supabase 升級與前台部署，並以交易回滾驗證研究卡的擁有者讀寫、跨帳號隔離與匿名拒絕。上市、上櫃共 36 份歷史月報已補入快取。首次美股原始價格重建期間，介面保留明確標示的舊榜單；首批完整發布成功後自動切換。爬蟲執行結果以 GitHub Actions 及介面資料日期為準。

## 測試與資料限制

```sh
pip install -r crawler/requirements.txt -r requirements-dev.txt
python -m pytest -q
npm install --ignore-scripts
npx playwright install chromium
npm test
# 只跑前台測試（真實 Tabulator / Chart.js，模擬 Supabase）
npm run test:ui
```

檢查涵蓋 SEC/台股解析、評分、快取、發布交易與 RLS、介面登入/重試/篩選，以及既有 LINE 指令。`tests/usability.test.cjs` 保留原本 20 個易用性情境，另補手機篩選、台股條件還原、鍵盤循環與瀏覽器儲存失敗情境，使用與前台相同版本的表格和圖表套件。這是自動化操作測試，並非真人受測結果。測試使用本機資料與模擬服務，不會向使用者發送 LINE 或 Telegram 訊息。部署到其他環境時仍需另外確認真實 API 權限與 Supabase 設定。

Massive 的報酬率包含股票分割調整、不包含股息。SEC 財報取得日期也不是財報期間，申報本身可能落後。HN 名稱比對仍可能有同名誤差；百分位分數仍受當日股票池影響。

## 資料來源與授權

- 價量：Massive。基本面：SEC EDGAR companyfacts。預設仍需登入才能讀取；公開資料前請確認各來源授權。
- 募資案：SEC EDGAR（公開申報）。請維持 `SEC_USER_AGENT`，並不要調高請求頻率。
- 社群關注度：Hacker News Search API。
- 前端套件（皆 MIT，已鎖定版本，無需建置）：Tabulator 6.3.0、Chart.js 4.4.4、supabase-js 2.45.4。要再加一層保護，可以替 `docs/index.html` 的三個 script 加上 SRI（`integrity` 屬性）。

## 檔案

```
supabase/schema.sql          資料表、檢視、權限（預設私有）
crawler/macro.py             市場情緒分頁的爬蟲（VIX、黃金、匯率、全球指數）
docs/macro.js                市場情緒分頁（卡片與圖表）
crawler/                     config 門檻 · universe · prices · fundamentals · attention · score · formc · run
.github/workflows/daily.yml  排程、失敗通知、心跳
docs/                        index.html · style.css · app.js · config.js
tests/test_core.py           離線測試
```

## 市場情緒分頁（恐慌指數、全球股市、黃金與匯率）

儀表板最上層「美股／台股／市場情緒」的第三個分頁，全部放在同一頁：① VIX、台股波動度、加密貨幣恐慌貪婪；② 台股成交與參與者（上市成交金額、站上 60 日均線比例、每月官方散戶佔比、融資餘額、上櫃參與者佔比與當沖、微台散戶多空比、外資台指期淨部位；`crawler/tw_market.py`，只供參考不計分）；③ 主要股市指數：S&P 500、日經 225 與台灣加權指數對照（上證、DAX、Nifty 只有 Yahoo 可抓，已移除；名單在 `crawler/macro.py` 的 `INDICES`，另需同步 `docs/macro.js` 的 `DEFS` 與 `SECTIONS`）；③ 國際金價、美元兌台幣、台幣金價（每台錢，由前兩者換算的理論值）。顏色：台灣項目（加權指數、台幣金價）紅漲綠跌，其他國際慣例；恐慌類讀數不用漲跌色。

- 資料表：`macro_series`、`macro_status`。**上線前先在 Supabase 依序執行** `supabase/migrations/20261215_macro_series.sql`、`20261216_alert_level.sql`（`schema.sql` 已包含同內容，可重複執行）。
- 爬蟲：`python -m crawler.macro`，workflow `macro-crawl.yml` 每天 23:30（台北）執行，也可手動執行。每個來源各自容錯，失敗會寫進 `macro_status`、前台「資料來源與狀態」會標出，並開一則 `crawler-failure` issue。沒啟用的來源只標「未啟用」，不算失敗。
- LINE：每日摘要在已有其他內容時多一行「市場溫度」（不會單獨觸發推播）；隨時可傳「市場溫度」查看 VIX、台股波動度、恐慌貪婪、美元兌台幣、國際金價的最新讀數（「更多功能」卡片也有按鈕，不需要改選單圖片）；可設提醒，例如 `提醒 VIX>30`、`提醒 台股波動>40`、`提醒 FNG<25`，刪除用 `刪提醒 VIX`。須先執行 `20261216_alert_level.sql` 並重新部署 line-webhook。

### 資料來源與授權（只用免費來源；不會也不應使用任何付費資料）

此表是依各來源公開條款整理，不是法律意見；條款會變，請以官方頁面為準。專案是個人研究用途、儀表板需登入。**不要把資料公開轉散布或商用。**

| 項目 | 來源 | 費用／條件 |
| --- | --- | --- |
| VIX、美元兌台幣、S&P 500、日經 225 | FRED 官方 API（聖路易聯儲） | 免費，需申請免費 `FRED_API_KEY`（設為 Actions Secret）。FRED 說明這些資料有第三方版權，個人非商業使用可以，要轉作他用須向版權方取得許可 |
| 台股波動度 | 本專案用加權指數收盤價計算（20 日漲跌年化標準差） | 不另外抓資料。取代台灣 VIX：期交所沒有提供開放授權版本，2026-12-24 移除 |
| 台股個股收盤、加權指數 | 上市：證交所 OpenAPI `STOCK_DAY_ALL`、`FMTQIK`；上櫃：櫃買中心 data.gov.tw 11370 | 免費；政府資料開放授權條款。只有最新一個交易日，上市隔天才更新，漏抓無法回補 |
| 三大法人個股買賣超（只有上櫃） | 櫃買中心 data.gov.tw 11856 | 免費；政府資料開放授權條款。上市沒有開放授權版本，2026-12-24 移除 |
| 月營收 | 證交所／櫃買中心 OpenAPI `t187ap05` | 免費；政府資料開放授權條款。只有最新月份，逐月累積；不再讀取公開資訊觀測站網頁 |
| 上市成交金額、融資餘額（張） | 證交所 OpenAPI `FMTQIK`、`MI_INDEX4`、`MI_MARGN` | 免費；政府資料開放授權條款。只有當月或最新一日，歷史靠每日累積 |
| 上櫃三大法人金額、上櫃當沖 | 櫃買中心開放資料（data.gov.tw 11743、11627） | 免費；政府資料開放授權條款 |
| 每月散戶／外資佔比 | 金管會開放資料 104026 | 免費；政府資料開放授權條款。檔案只保留 3 個月且更新較慢 |
| 微台散戶多空比、外資台指期淨部位 | 期交所 OpenAPI 每日報表 | 免費；政府資料開放授權條款。只有最新一天 |
| 美國金融壓力指數 | FRED `STLFSI4`（聖路易聯儲） | 免費；須標示來源 |
| 刻意不採用 | 證交所網站（`www.twse.com.tw`，含 `T86`、`BFI82U`、`TWTB4U`）、公開資訊觀測站、期交所網站的 VIX 檔 | 網站條款禁止自動下載，或沒有同意不得使用。`tests/test_tw.py` 有測試擋住這些網址 |
| 台灣加權指數 | 證交所 OpenAPI `FMTQIK` | 免費；證交所 OpenAPI 屬政府資料開放授權條款（需標示出處） |
| 千張大戶每週快照（`tw_holder_weekly`） | 集保結算所開放資料「集保戶股權分散表」CSV | 免費；政府資料開放授權條款（需標示出處）。檔案只有最新一週，漏存無法重抓；目前只存不顯示。上線前先執行 `20261224_tw_holder_weekly.sql` |
| 台股暫行榜（`tw_interim_board`） | 上面已列的證交所 OpenAPI 與櫃買開放資料，沒有新增來源 | 主榜重建期間的替代清單：只看營收年增與累計年增，未驗證，不進分數與成績單，主榜恢復後自動清空。上線前先執行 `20261230_tw_interim_board.sql` |
| 加密貨幣恐慌貪婪 | alternative.me API | 免費；顯示資料處要標示來源（頁面已標示並連結） |
| 國際金價（美元／盎司） | gold-api.com 現貨價 `/price/XAU` | 免費、免金鑰。條款（2026-09-10 版）允許商業使用，未禁止儲存；只要求不濫用（同一資產 30 秒內勿重複請求，我們一天一次）。只給當下價格，歷史靠每天累積；歷史端點需要免費金鑰（每小時 10 次），尚未啟用。資料來源與正確性不保證，頁面已標示 |
| 已移除 | Yahoo Finance（yfinance） | 條款限制自動化抓取，2026-12-24 移除備援程式 |
| 已評估、不採用 | API Ninjas 免費版、LBMA／FRED 金價 | API Ninjas 免費版限個人非商業、**禁止快取與儲存**，要能儲存須付費方案；LBMA 金價已因 ICE 授權從 FRED 移除 |
| 美股價格 | Massive（原 Polygon）免費 Basic 方案 | 只能用免費方案（約 2 年日線、每分鐘 5 次）。若你的金鑰是付費方案請改回免費或移除 |
| 美股申報 | SEC EDGAR | 免費；須在 `SEC_USER_AGENT` 填聯絡資訊，且每秒不超過 10 次 |
| AI 解讀 | Gemini（選配） | 預設關閉（`LINE_AI_ENABLED=0`）；啟用前確認專案沒綁計費 |

- 測試：`tests/test_macro.py`、`tests/test_digest_macro.py`、`tests/macro.test.cjs`、`tests/line_webhook.test.mjs`。
