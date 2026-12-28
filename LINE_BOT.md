# LINE 個人研究助理

目前以專案已有的台股、美股評分快照、自選股、筆記與提醒為核心。一般查詢與對話操作不需要 AI API；選配 AI 僅解讀公開評分資料。沒有新增盤中報價、通用聊天或個人行事曆服務。

## 免費可用範圍

查核日期：2026-10-18。以下是服務公布的規則，實際帳號方案與剩餘額度仍以各服務後台為準。

| 項目 | 免費範圍與本專案做法 |
| --- | --- |
| LINE 台灣輕用量 | 月費 0 元、每月 200 則。2026-11-01 調價公告維持輕用量不變。[官方公告](https://tw.linebiz.com/column/LINEOA-2026-Price-Plan/) |
| 主動查詢 | 使用 Reply API，不計入上述訊息則數。仍受 API 與主機限制，並非保證無限服務。[官方說明](https://developers.line.biz/en/tips/2026/05/28/how-to-count-messages/) |
| 主動推播 | 單一收件者、每市場每快照最多一次；有值得通知的變動才發。提醒合併進摘要。預設檢查全帳號本月用量低於 100，並保留方案額度 20 則；查不到額度就不發。 |
| 長摘要 | 同一請求最多 5 個文字物件，對一名收件者仍計 1 則；超過容量就不發、不把提醒標成已通知。[計數規則](https://developers.line.biz/en/tips/2026/05/28/how-to-count-messages/) |
| Supabase | 免費資料庫 500 MB、每月 500,000 次 Edge Function 呼叫；低活動專案可能暫停。[官方定價](https://supabase.com/pricing) |
| GitHub Actions | 公開儲存庫的標準託管 runner 免費；私人 GitHub Free 帳號一般包含每月 2,000 分鐘。[官方帳務說明](https://docs.github.com/en/billing/concepts/product-billing/github-actions) |
| Gemini（選配） | 預設關閉。啟用前確認所選模型與 API 專案有免費額度。程式每日上限預設 10 次、最多 20 次；同模型同資料快照共用快取。免費層輸入可能用於改善產品，因此只送公開評分欄位。[定價](https://ai.google.dev/gemini-api/docs/pricing)與[速率限制](https://ai.google.dev/gemini-api/docs/rate-limits) |

兩個市場即使每個日曆日各送一份，31 天也只是 62 次請求；實際只在工作日爬蟲更新且有異動時發送。週報目前由使用者輸入指令查詢，沒有額外週報推播。`LINE_MONTHLY_CAP` 是程式預算，不能判斷或更改帳號付費月費，也不能阻止其他服務使用同一帳號推播。

## 操作範例

| 輸入 | 行為 |
| --- | --- |
| `台股 2` → `下一頁` | 保留台股市場並切到第 3 頁 |
| `台積電` → `加入自選` | 查詢後，以目前股票執行操作 |
| `把台積電加入自選` | 先解析公司名稱；有多檔候選時顯示選項 |
| `筆記 2330 關注下次營收` | 儲存／取代該檔筆記，最多 2,000 字 |
| `筆記 2330`、`看筆記` | 讀取筆記；空白內容不再覆寫舊筆記 |
| `我的筆記`、`搜尋筆記 營收` | 最近 10 筆，或依內容搜尋 |
| `清除筆記 2330` | 明確清除該檔筆記 |
| `提醒 2330` | 選擇分數／排名條件，收盤資料更新後檢查 |
| `解讀 2330` | 預設提供數據摘要；啟用 AI 後背景整理，再點「查看解讀」 |
| `新話題` | 重設目前市場、股票與頁碼 |
| `額度` | 查 LINE 本月推播用量 |
| `系統狀態` | 最近回覆異常與推播狀態；不代表使用者已讀 |
| `台股研究雷達`、`美股研究雷達` | 依與網頁相同的線索、風險及資料缺口分類；範圍為主榜前 500 檔 |
| `研究 台積電`、`研究這檔` | 顯示該股票的研究線索、風險與待查事項 |
| `台股成長估值` | 主榜前 500 檔內，成長與相對估值皆至少 60，按相對估值排序；非合理股價 |
| `我的研究` | 依目前市場查看自己的研究卡及驗證日期；最多讀取最早驗證的 30 張 |
| `預設台股`、`預設美股` | 明確儲存下次對話的預設市場 |
| `記住這檔` | 明確儲存目前股票，跨次對話接續；不會加入自選或產生推播 |
| `我的設定`、`清除偏好` | 查看／清除預設市場與記住的股票；不刪除自選、筆記或研究卡 |

短期上下文只保存市場、股票與頁碼，閒置 24 小時後改用你明確設定的偏好；沒有設定則從美股開始。記住的股票只在符合預設市場時使用。偏好不送 AI，也不保存完整對話。自然語句可用「請幫我看看台積電」「台股有哪些值得研究的股票」「今天有什麼變化」。這仍是限定研究範圍的指令理解，沒有通用聊天、行事曆或任意任務規劃。快速選單的美股／台股分頁也會更新市場。Bot 只接受 `LINE_USER_ID` 擁有者的一對一訊息；群組／聊天室事件不回覆。提醒是資料更新後的條件通知，並非即時股價提醒。

底部研究助理選單提供「今日動態、主榜排名、自選清單、個股解讀、我的筆記、工具箱」。研究雷達、成長估值、我的研究、個人設定、系統狀態、週報、大戶／法人、提醒與網頁入口位於工具箱。採 2500×1686 大版面，上方為兩個市場分頁，下方為三欄兩列的整格按鈕。圖片與點擊範圍共用 `menu.json` 的 `tabAreas`、`cellAreas` 座標，由 `scripts/make_richmenu.py` 繪圖，分隔線直接對齊操作邊界。

從 LINE 開啟網頁時，先點卡片／工具箱的「開啟網頁」，Bot 才產生新的短效登入連結；點最新回覆的「直接開啟」即可，不寄 Email。Supabase token hash 放在網址 fragment，由網頁直接交換登入狀態，不經驗證網址重新導向。連結仍然只能使用一次、依專案 OTP 設定到期；既有登入有效時可繼續用，失效時網頁提示回 LINE 傳送「儀表板」。舊訊息中的連結不會被部署改寫，請使用新回覆。

卡片配色與選單一致（深藍底、靛藍按鈕，卡片與每日推播的色票在 `theme.json`，選單圖在 `scripts/make_richmenu.py`）。「說明」是可左右滑的四張卡；工具箱依「看市場／做研究／提醒與設定」分組，不重複選單已有的功能；「市場溫度」「我的筆記」「募資」也以卡片回覆。個股卡把正向訊號（法人買超、投信連買、營收創高、多訊號共振）與「風險與資料」分開列，新增旗標時要在 `SIGNALS` 或 `FLAGS` 補中文名稱。

## 程式結構

`supabase/functions/line-webhook/` 依用途分檔，改哪一塊就開哪個檔：

| 檔案 | 內容 |
| --- | --- |
| `theme.json` | 色票，Bot 卡片與每日推播共用 |
| `ui.ts` | 版型元件：標題列、清單列、數字列、標籤、進度條、按鈕 |
| `format.ts` | 數字、日期、標籤中文名稱 |
| `cards/*.ts` | 各類卡片：個股、清單、今日與週報、成績單、市場溫度、研究、工具。只排版，不查資料庫 |
| `commands.ts` | 把訊息轉成指令 |
| `db.ts` | 資料庫存取與網頁登入連結 |
| `handlers.ts` | 每個指令：查資料，再交給卡片 |
| `index.ts` | webhook 驗簽、去重、回覆 |
| `crawler/line_cards.py` | 每日推播卡片 |

每張卡片的順序固定：標題 → 一句結論 → 重點數字 → 資料日期。說明放最後或第二頁。新增卡片時，把範例加進 `tests/line_cards.test.mjs` 的 `samples()`，大小、空白文字、按鈕長度與配色會自動檢查。

## 部署

1. 原有的 `supabase/schema.sql` 與 `supabase/schema_tw.sql` 資料表須已建立。此次新增的是 `supabase/schema_line.sql`，不修改既有評分與筆記資料。
2. GitHub Actions Secrets 沿用 `SUPABASE_ACCESS_TOKEN`、`SUPABASE_URL`、`SUPABASE_SERVICE_KEY`、`LINE_CHANNEL_SECRET`、`LINE_CHANNEL_TOKEN`、`LINE_USER_ID`。若 Supabase Auth 有多個帳號，必須新增 `OWNER_UID`，指向自己的儀表板使用者 UUID；只有一個帳號時可自動選取。
3. 合併到 `main` 或手動執行 `deploy-line-bot`。流程先跑 Node／Python／PostgreSQL 測試，再以 service key 驗證資料表版本。版本正確則直接設定 secrets、部署 function；未確認版本時，才以 Supabase Management API 執行冪等 SQL。任何步驟失敗即停止。`PROJECT_REF` 延用既有工作流程設定。
4. 若部署 token 沒有資料庫 SQL 權限，可先在該專案的 Supabase SQL Editor 執行完整 `supabase/schema_line.sql`，再重跑部署；既有 `SUPABASE_SERVICE_KEY` 即可確認版本，不必增加部署 token 權限。版本函式只授權 service role，並在 SQL 交易完成後才生效。日後變更 SQL 須同步更新 schema 與 Python 腳本的版本值。自動執行 SQL 仍需 Management API 權限，參考 [Run a query API](https://supabase.com/docs/reference/api/v1-run-a-query)。
5. 確認 LINE Webhook 指向 `/functions/v1/line-webhook`，開啟 webhook 與重新傳送。部署維持 JWT verification 關閉，由 LINE 簽章驗證請求。
6. 在自己的 LINE 私聊依序驗收：`說明`、`台股 2`、`下一頁`、股票名稱、`加入自選`、寫／讀筆記、`額度`。`解讀` 在未啟用 AI 時也應回覆數據摘要。

部署也會等待 GitHub Pages 更新登入頁，實測一次產生／交換短效 token（不寄信，僅登出該測試 session），然後更新 Bot，最後同步兩張 LINE 選單。同步直接上傳儲存庫內圖片，核對圖片雜湊、分頁 alias、預設與擁有者個人綁定，保留原本台股／美股選擇。相同內容重跑不重建，既有選單保留供回復，不會自動刪除。參考 [LINE 個人選單優先順序](https://developers.line.biz/en/docs/messaging-api/use-per-user-rich-menus/) 與 [Supabase token hash 驗證](https://supabase.com/docs/reference/javascript/auth-verifyotp)。

推播時間由 Supabase pg_cron 準時啟動（`supabase/migrations/20261107_cron_dispatch.sql`）：台股資料只用開放授權檔案，上市收盤隔天才公布，週二至週六台北 09:15 觸發爬蟲（`20261225_tw_cron_morning.sql`），台股摘要說的是**前一個交易日**，有新交易日才會送；美股週一至週五 21:35 UTC（台北隔天早上 05:35）觸發，完成後送美股摘要。GitHub 自己的排程常晚數小時，保留為備援；每次定時執行先跑 `crawler/schedule_guard.py`，當天已完成就跳過，摘要也有 delivery key 防重複。啟用前需建立只有 Actions 讀寫權限的 GitHub fine-grained token，存進 Supabase Vault（名稱 `github_dispatch_token`），再執行該 SQL；檢查方式寫在 SQL 檔開頭。沒有新快照或異動時不發送。

摘要在 LINE 以一張 Flex 卡片呈現（仍算 1 則），標題、提醒、自選異動分段顯示，下方按鈕「今日」「自選」「開啟網頁」送出的是 Bot 指令，點了走免費的回覆訊息。卡片超過 25 KB 時改送純文字。Telegram 維持純文字。

### 選配 AI

先確認 Google AI Studio 中所選專案與模型的免費資格；本程式無法驗證 Google 帳單狀態。使用已啟用計費的 API 專案可能產生費用。

- Secret：`GEMINI_API_KEY`。
- Variables：`LINE_AI_ENABLED=1`、`LINE_AI_DAILY_LIMIT=10`、`GEMINI_MODEL=gemini-2.5-flash`（以目前可用模型為準）。
- 重新執行 `deploy-line-bot`。停用時將 `LINE_AI_ENABLED` 改回 `0` 並重新部署。

AI 只接收明確列出的公開股票／評分欄位，不接收 LINE ID、自選清單、筆記或對話紀錄。不啟用搜尋接地、不切換付費供應商。每次新解讀先原子預扣一次日額度；失敗也不退還，避免重試耗盡上游額度。背景作業不推播，使用者點「查看解讀」取得結果。逾時、429 或額度用完時回到數據摘要；同快照的失敗狀態保留至快取清理。

## 送達、重試與維運

- `line_events` 以原子 claim 與 attempt UUID 防止同一 webhook 重做操作，先保存回覆結果，再呼叫 LINE。HTTP 429／5xx／連線不確定時回 503，LINE 啟用 webhook redelivery 後可重送；只補送已保存的回覆，不再執行原操作。每事件最多 3 次 claim、20 分鐘回覆重送窗口；同時處理的事件保留 45 秒租約。回覆 4xx 等永久錯誤記為失敗。
- 操作中斷而無法確認結果時，不重新寫入；改提示先查清單。舊版事件保持已處理。回覆成功後清除暫存內容；失敗回覆可能短暫包含私人筆記，僅 service role 可讀。後續事件會清除超過 20 分鐘的暫存內容，並清除超過 7 天的事件。登入 token 絕不寫入回覆暫存。
- 已送出但回應／資料庫確認遺失時，無法保證辨認 LINE 是否已接受；重送沿用同一 reply token，不切換付費推播。回覆 token 的有效性與重送次數仍受 LINE 限制。參考 [Webhook 重送規則](https://developers.line.biz/en/docs/messaging-api/receiving-messages/#webhook-redelivery)。
- `line_deliveries` 在送出前保存完整內容、提醒 ID 和 LINE retry key。同收件者／市場／日期重跑沿用原內容；LINE 已接受的相同 retry key 視為成功。超過 23 小時的未完成紀錄停止自動重試，需查 log 與 LINE 送達情況。**跨快照日期的網路不確定狀態仍不能保證恰好送達一次。**
- 沒有新內容時的通知（各算 1 則，受同一額度上限管制，不消耗提醒）：美股最新快照在前一個時段已推過時，送「美股沒有新資料」，每天最多一次；台股榜單重新累積期間，每週六送一次「台股榜單累積進度」。關閉該市場通知後不會送。
- LINE 成功後才標記該份訊息包含的提醒；同時啟用 Telegram 時，僅 Telegram 成功不會消耗 LINE 提醒。LINE 接受請求不等於使用者已讀。
- 推播失敗、額度查詢失敗、超長摘要或過期重試會保存狀態，並使正式爬蟲／digest 工作結束為失敗，沿用原有 GitHub 工作失敗通知。額度已滿屬正常跳過。只記錄錯誤類別／HTTP 狀態，不輸出 token、訊息內容或上游錯誤全文。可在 LINE 輸入「系統狀態」查看。這些情況不會自動切換付費服務。
- events 與 AI cache／usage 在後續呼叫時清除超過 7 天的記錄；sessions 與 preferences 覆寫同一筆，deliveries 保留作為送達稽核。日後清理 deliveries 時須保留仍可能重跑的日期。
- 所有新增資料表開啟 RLS，不授權 anon/authenticated 讀寫，只有後端 service role 可以操作；不將完整對話或私密筆記寫入 AI 快取。

## 測試

```sh
pip install -r crawler/requirements.txt pytest
python -m pytest -q
npm install --ignore-scripts
node --test tests/*.test.mjs  # Node 22.18+，含 PGlite 狀態與權限測試
```

CI 另使用一次性 PostgreSQL 17，重複套用 schema 並驗證額度、去重、凍結訊息與權限。離線測試涵蓋七筆提醒完整顯示、UTF-16 長度、推播逾時重試、409 已接受、資料庫確認失敗、LINE／Telegram 部分成功、額度不足、台美股分流，以及 AI 關閉／快取／429。真實 LINE 送達與 AI 專案資格仍需部署後驗收。

### 2026-10-21 版本驗收

SQL 版本為 `2026-10-21.1`，必須先套用 SQL 才能更新 function 或執行新版 digest。保留舊欄位與舊 claim 函式，允許舊 function 在 migration 期間運作。回復應用程式時保留新增資料表與欄位即可。

測試覆蓋回覆 500／網路不確定／400、送達確認遺失、並行事件與舊執行個體隔離、回覆內容到期、重試上限、舊版事件相容、研究規則與網頁一致、資料缺漏篩選、私人研究卡與偏好權限。研究分類規則位於 `research.ts`，修改網頁 `docs/research.js` 的判斷時須同步調整並通過一致性測試。
