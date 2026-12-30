const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fixture = require('./fixtures/usability.cjs');
const repo = path.join(__dirname, '..');
const rows = '#tbl-stock .tabulator-row';
const tasks = [];
const task = (id,title,expected,steps,opts,run) => tasks.push({id,title,expected,steps,opts,run});
const title = p => p.locator('#drawer-title').innerText();
const text = (p,s) => p.locator(s).innerText();
const count = p => p.locator(rows).count();
const settle = p => p.waitForTimeout(180);
async function search(p,q){await p.locator('#f-q').fill(q);await settle(p);}
async function stock(p,t){await search(p,t);await p.locator(rows).first().click();await p.locator('#drawer.open').waitFor();}
async function reload(p){await p.reload();await p.locator(rows).first().waitFor();await settle(p);}

task('U01','登入前隔離與寄信回饋','登入前不讀取榜單；送出後顯示已寄出；模擬登入後顯示榜單',['開啟登入頁','填入 Email 並寄送','模擬登入成功'],{login:true},async(p,o)=>{
  assert.equal(await p.locator('#app').isVisible(),false);assert.equal(await p.evaluate(()=>__calls.length),0);
  await p.locator('#login-email').fill('reader@example.test');await p.locator('#login-form button').click();await p.waitForFunction(()=>document.querySelector('#login-msg').textContent.includes('已寄出'));
  assert.equal(await p.evaluate(()=>__otpArgs.options.shouldCreateUser),false);
  await p.evaluate(()=>{__signedIn=true;__auth('SIGNED_IN');});await p.locator(rows).first().waitFor();o.rows=await count(p);assert.ok(o.rows>0);
});
task('U02','登入等待時避免重複寄送','請求進行中停用寄送按鈕，只有一次請求',['輸入 Email','送出後立即檢查按鈕狀態','若仍可按，再按一次'],{login:true,slowLogin:true},async(p,o)=>{
  await p.locator('#login-email').fill('reader@example.test');await p.locator('#login-form button').click();
  o.disabled=await p.locator('#login-form button').isDisabled();if(!o.disabled)await p.locator('#login-form button').click();
  o.requests=await p.evaluate(()=>__otp);assert.ok(o.disabled&&o.requests===1,`按鈕停用=${o.disabled}，寄送請求=${o.requests}`);
});
task('U03','登入斷線後可辨識錯誤並重試','失敗後有明確錯誤；網路恢復後可再次送出',['模擬寄信網路例外','檢查提示','恢復連線後重試'],{login:true,loginFail:true},async(p,o)=>{
  await p.locator('#login-email').fill('reader@example.test');await p.locator('#login-form button').click();await p.waitForTimeout(250);
  o.message=await text(p,'#login-msg');assert.match(o.message,/失敗|無法|連線|重試/,'網路例外未轉成可理解的錯誤提示');
  await p.evaluate(()=>{__loginFail=false;});await p.locator('#login-form button').click();await p.waitForFunction(()=>document.querySelector('#login-msg').textContent.includes('已寄出'));
});
task('U04','搜尋股票、開啟詳情與返回','搜尋正確結果；詳情代號正確；Escape 返回原列',['搜尋 ROBT','開啟詳情','按 Escape'],{},async(p,o)=>{
  await stock(p,'ROBT');assert.equal(await title(p),'ROBT');await p.keyboard.press('Escape');
  assert.equal(await p.locator('#drawer').getAttribute('aria-hidden'),'true');o.focus=await p.evaluate(()=>document.activeElement.textContent);assert.match(o.focus,/ROBT/);
});
task('U05','零結果後清除篩選','零結果有提示；點全部可恢復主榜',['搜尋不存在的代號','讀取空結果提示','點全部'],{},async(p,o)=>{
  await search(p,'NO_SUCH_STOCK');assert.equal(await count(p),0);o.empty=await text(p,'#tbl-stock');assert.match(o.empty,/沒有符合條件/);
  await p.locator('[data-view=all]').click();await settle(p);o.restored=await count(p);assert.equal(o.restored,9);assert.equal(await p.locator('#f-q').inputValue(),'');
});
task('U06','最低分數與風險篩選','所有可見列達到門檻，並移除高風險樣本 MDTX',['最低分數設為 65','勾選隱藏高風險','核對結果'],{},async(p,o)=>{
  await p.locator('#f-min').fill('65');await p.locator('#f-risk').check();await settle(p);o.table=await text(p,'#tbl-stock');
  assert.equal(await count(p),3);assert.doesNotMatch(o.table,/MDTX/);assert.match(o.table,/FINB/);assert.match(o.table,/ROBT/);assert.match(o.table,/CLOUD/);
});
task('U07','儲存與重用自訂條件','自訂視圖重載後仍可套用相同條件',['搜尋 ROBT 並勾選大戶','儲存條件','重載後清除條件','再次套用自訂視圖'],{},async(p,o)=>{
  assert.equal(await p.locator('label[for=view-name]').innerText(), '條件組名稱');
  assert.match(await text(p, '#view-help'), /目前篩選.*此瀏覽器/);
  await p.locator('#view-save').click();
  assert.match(await text(p, '#view-msg'), /請先輸入/);
  await search(p,'ROBT');await p.locator('#f-smart').check();await p.locator('#view-name').fill('我的研究');await p.locator('#view-save').click();
  assert.match(await text(p, '#view-msg'), /已儲存「我的研究」/);
  await reload(p);await p.locator('[data-view=all]').click();await p.locator('[data-view=s0]').click();await settle(p);
  assert.equal(await p.locator('#f-q').inputValue(),'ROBT');assert.ok(await p.locator('#f-smart').isChecked());assert.equal(await count(p),1);o.saved=await p.evaluate(()=>JSON.parse(localStorage.getItem('tc_views')));
});
task('U08','加入自選與筆記儲存','新增自選後可輸入筆記；失焦儲存後重載仍保留',['開啟 FINB','加入自選','填寫筆記並移開焦點','重載後查看'],{},async(p,o)=>{
  await stock(p,'FINB');await p.locator('#w-toggle').click();await p.locator('#w-note').waitFor({state:'visible'});
  await p.locator('#w-note').fill('觀察下一季營收');await p.locator('#drawer-title').click();await p.waitForFunction(()=>document.querySelector('#w-msg').textContent==='已儲存');
  await reload(p);await stock(p,'FINB');o.note=await p.locator('#w-note').inputValue();assert.equal(o.note,'觀察下一季營收');o.writes=await p.evaluate(()=>__data.user_watch);
});
task('U09','移除自選後清單即時更新','移除唯一自選後，可見筆數立即歸零',['勾選只看自選','開啟 ROBT','移除自選','關閉詳情'],{},async(p,o)=>{
  await p.locator('#f-watch').check();await settle(p);assert.equal(await count(p),1);await p.locator(rows).first().click();await p.locator('#w-toggle').click();await settle(p);await p.keyboard.press('Escape');
  o.count=await text(p,'#count');assert.equal(await count(p),0);assert.match(o.count,/顯示 0 檔/);
});
task('U10','鍵盤進入筆記欄位','從自選按鈕按 Tab 可到筆記欄位',['開啟已有筆記的 ROBT','將焦點放到自選按鈕','按 Tab'],{},async(p,o)=>{
  await stock(p,'ROBT');await p.locator('#w-toggle').focus();await p.keyboard.press('Tab');o.focus=await p.evaluate(()=>document.activeElement.id);assert.equal(o.focus,'w-note','焦點循環跳過了筆記輸入框');
});
task('U11','金融業評分說明','金融業說明使用淨利率，不宣稱毛利率缺漏導致預設評分',['搜尋金融業樣本 FINB','開啟詳情','閱讀驗證項目'],{},async(p,o)=>{
  await stock(p,'FINB');o.explanation=await p.locator('#drawer-body .pillar').nth(1).innerText();assert.match(o.explanation,/淨利率/,'金融業說明沒有呈現實際使用的指標');assert.doesNotMatch(o.explanation,/偏低的預設值/);
});
task('U12','切換台股後判讀資料日期','台股顯示 2026-10-16，不沿用美股 2026-10-09 或美股來源',['載入日期較舊的美股','切換台股','核對日期與來源'],{oldUs:true},async(p,o)=>{
  await p.locator('[data-market=tw]').click();await p.locator('#tbl-tw .tabulator-row').first().waitFor();o.status=await text(p,'#status-text');o.sources=await text(p,'#source-status');
  assert.match(o.status,/2026-10-16/,'台股日期仍顯示美股日期');assert.doesNotMatch(o.sources,/Hacker News|SEC 募資/);
});
task('U13','從 LINE 連結開啟台股','2330 開啟台股詳情，使用新台幣、台股來源及主榜標籤',['開啟帶有 ?t=2330 的網址','核對詳情頁'],{link:'?t=2330'},async(p,o)=>{
  await p.locator('#drawer.open').waitFor();o.detail=await text(p,'#drawer-body');assert.equal(await title(p),'2330');assert.match(o.detail,/NT\$/,'台股使用了美元格式');assert.match(o.detail,/主榜第 1/);assert.doesNotMatch(o.detail,/SEC 申報|相對 SPY/);
});
task('U14','慢速網路下切換成績單','停留台股成績單時，較晚完成的美股請求不能覆蓋內容',['開啟回應較慢的美股成績單','立即切台股成績單','等待兩個請求完成'],{slowReports:true},async(p,o)=>{
  await p.locator('[data-tab=report]').click();await p.locator('[data-market=tw]').click();await p.locator('[data-tab=twreport]').click();await p.waitForTimeout(1100);
  o.report=await text(p,'#report-body');assert.equal(await p.locator('[data-tab=twreport]').getAttribute('aria-selected'),'true');assert.match(o.report,/加權指數/,'台股成績單被美股回應覆蓋');assert.doesNotMatch(o.report,/SPY/);
});
task('U15','單一來源失敗後重新載入','募資失敗不阻擋股票；恢復來源後能載入募資',['模擬募資來源失敗','確認股票可用','恢復來源並重新載入','切換募資頁'],{errors:['latest_fundraises']},async(p,o)=>{
  assert.ok(await count(p)>0);assert.match(await text(p,'#banner'),/募資資料載入失敗/);await p.evaluate(()=>{__errors=[];});await p.locator('#reload').click();await p.waitForFunction(()=>!document.querySelector('#reload').disabled);
  await p.locator('[data-tab=raise]').click();await p.locator('#tbl-raise .tabulator-row').first().waitFor();o.raise=await text(p,'#tbl-raise');assert.match(o.raise,/New Robotics Labs/);
});
task('U16','手機找到股票並閱讀風險','390px 螢幕能搜尋、開啟股票並讀取風險；另外記錄首屏阻力',['檢查初始榜單位置','搜尋 MDTX','開啟詳情閱讀風險','關閉詳情'],{width:390,height:844},async(p,o)=>{
  o.initial=await p.evaluate(()=>({firstRowTop:document.querySelector('#tbl-stock .tabulator-row').getBoundingClientRect().top,height:innerHeight,width:innerWidth,pageWidth:document.documentElement.scrollWidth}));
  await stock(p,'MDTX');assert.match(await text(p,'#drawer-body'),/現金跑道短/);await p.keyboard.press('Escape');assert.equal(await p.locator('#drawer').getAttribute('aria-hidden'),'true');
  if(o.initial.firstRowTop>=o.initial.height)o.friction='初始畫面看不到第一筆股票，需先捲動超過一個畫面。';
});
task('U17','小螢幕深色模式閱讀榜單','320px 深色模式可搜尋並開啟詳情；頁面不產生整體橫向溢出',['以 320px 深色模式開啟','搜尋 ROBT','閱讀詳情'],{width:320,height:720,dark:true},async(p,o)=>{
  o.layout=await p.evaluate(()=>({pageWidth:document.documentElement.scrollWidth,viewport:innerWidth}));assert.ok(o.layout.pageWidth<=o.layout.viewport,'頁面有整體橫向溢出');
  await stock(p,'ROBT');assert.equal(await title(p),'ROBT');
});
task('U18','進階篩選重新整理後保留','大戶與自選勾選狀態及結果在重載後保持一致',['勾選只看大戶與只看自選','重新整理','比較條件與筆數'],{},async(p,o)=>{
  await p.locator('#f-smart').check();await p.locator('#f-watch').check();await settle(p);o.before=await count(p);await reload(p);
  o.after=await count(p);o.smart=await p.locator('#f-smart').isChecked();o.watch=await p.locator('#f-watch').isChecked();assert.ok(o.smart&&o.watch&&o.before===o.after,'重新整理後遺失進階篩選');
});
task('U19','台股列表直接開啟詳情','從台股列表點選時呈現台股來源、新台幣與正確榜單',['切換台股','搜尋 2330','點選股票列'],{},async(p,o)=>{
  await p.locator('[data-market=tw]').click();await p.locator('#t-q').fill('2330');await settle(p);
  await p.locator('#tbl-tw .tabulator-row').first().locator('[tabulator-field=score]').click();await p.locator('#drawer.open').waitFor();o.detail=await text(p,'#drawer-body');
  assert.equal(await title(p),'2330');assert.match(o.detail,/NT\$/);assert.match(o.detail,/主榜第 1/);assert.doesNotMatch(o.detail,/SEC 申報/);
});
task('U20','搜尋募資案與查看詳情','可找到募資案，看到截止日、目標金額與缺少進度的提示',['切換未上市募資','搜尋 Robotics','開啟募資案'],{},async(p,o)=>{
  await p.locator('[data-tab=raise]').click();await p.locator('#r-q').fill('Robotics');await settle(p);await p.locator('#tbl-raise .tabulator-row').first().click();await p.locator('#drawer.open').waitFor();await settle(p);
  o.detail=await text(p,'#drawer-body');assert.match(o.detail,/New Robotics Labs/);assert.match(o.detail,/2099-11-20/);assert.match(o.detail,/500(?:\.0)?K/);assert.match(o.detail,/尚無|還沒有|未找到|沒有/);
});

task('U21','手機收合篩選仍可調整與辨識','展開後可操作篩選，重載後保留條件並顯示數量',['展開篩選','選大戶與自選','重載並檢查數量','展開來源詳情'],{width:390,height:844},async(p)=>{
  assert.equal(await p.locator('#f-smart').isVisible(), false);
  await p.locator('#filter-toggle').click();
  await p.locator('#f-smart').check();await p.locator('#f-watch').check();
  await reload(p);
  assert.match(await text(p, '#filter-toggle'), /展開篩選（2）/);
  assert.equal(await count(p), 1);
  await p.locator('#filter-toggle').click();
  assert.ok(await p.locator('#f-smart').isChecked());assert.ok(await p.locator('#f-watch').isChecked());
  await p.locator('#filter-toggle').click();
  assert.equal(await p.locator('#source-status').isVisible(), false);
  await p.locator('#source-details summary').click();
  assert.ok(await p.locator('#source-status').isVisible());
});
task('U22','台股篩選與市場重新整理後保留','仍停留台股，維持法人篩選與台股日期',['切換台股','只看法人買超','重新整理'],{oldUs:true},async(p)=>{
  await p.locator('[data-market=tw]').click();await p.locator('#t-inst').check();
  await p.reload();await p.locator('#tbl-tw .tabulator-row').first().waitFor();
  assert.equal(await p.locator('[data-market=tw]').getAttribute('aria-selected'), 'true');
  assert.ok(await p.locator('#t-inst').isChecked());
  assert.equal(await p.locator('#tbl-tw .tabulator-row').count(), 1);
  assert.match(await text(p, '#status-text'), /台股.*2026-10-16/);
  await p.locator('[data-market=us]').click();
  assert.match(await text(p, '#status-text'), /美股.*2026-10-09/);
});
task('U23','鍵盤在詳情兩端循環','Tab 與 Shift+Tab 留在對話框',['從最後一個連結 Tab 到關閉按鈕','反向回最後一個連結','Escape 返回'],{},async(p)=>{
  await stock(p,'ROBT');await p.locator('#drawer-body a[href*="tradingview.com/chart"]').focus();await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(()=>document.activeElement.id), 'drawer-close');
  await p.keyboard.press('Shift+Tab');
  assert.match(await p.evaluate(()=>document.activeElement.href||''), /tradingview\.com\/chart/);
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('#drawer').evaluate(el=>el.inert), true);
});

// These scenarios run the production table and chart libraries. Only Supabase is simulated.
task('U24','瀏覽器拒絕儲存條件時提供重試提示','儲存失敗不能顯示成功，也不建立無法保留的按鈕',['模擬瀏覽器拒絕儲存','命名並儲存條件'],{},async(p)=>{
  await p.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'tc_views') throw new Error('Storage unavailable');
      return original.call(this, key, value);
    };
  });
  await p.locator('#view-name').fill('重要條件');await p.locator('#view-save').click();
  assert.match(await text(p, '#view-msg'), /儲存失敗.*重試/);
  assert.equal(await p.locator('[data-view=s0]').count(), 0);
});


async function editor(p,ticker='ROBT') {
  await stock(p,ticker);
  await p.locator('.research-editor summary').click();
  await p.locator('#rc-thesis').waitFor();
}
task('R25','雷達將已知風險與資料缺漏獨立列出','低分有證據仍能優先研究；缺漏與風險不可被總分掩蓋',[],{},async(p)=>{
  await p.evaluate(()=>{
    __data.latest_board[0].rs_6m=-.1;__data.latest_board[0].score=1;
    __data.latest_board[1].rs_6m=-.1;__data.latest_board[1].flags=['short_runway'];
    __data.latest_board[3].rs_6m=-.1;__data.latest_board[3].flags=['stale_fundamentals'];
  });
  await p.locator('#reload').click();await p.waitForFunction(()=>!document.querySelector('#reload').disabled);
  await p.locator('[data-tab=research]').click();
  assert.match(await text(p,'#research'),/FINB/);
  assert.equal(await p.locator('[data-research-ticker=ROBT]').count(),0);
  await p.locator('[data-category=risk]').click();assert.ok(await p.locator('[data-research-ticker=ROBT]').isVisible());
  await p.locator('[data-category=incomplete]').click();assert.ok(await p.locator('[data-research-ticker=CLOUD]').isVisible());
});
task('R26','研究卡保存證據、反證、日期與原筆記','重新整理後研究卡保留，原筆記不變',[],{},async(p)=>{
  await editor(p);await p.locator('#rc-thesis').fill('由標準零件轉為高附加價值產品');
  await p.locator('#rc-evidence').fill('年報 2026-10-01 https://example.com/report');
  await p.locator('#rc-counter_evidence').fill('<img src=x onerror=alert(1)> 客戶集中度偏高');
  await p.locator('#rc-invalidation').fill('連續兩季毛利下降');
  await p.locator('#rc-review_on').fill('2026-10-17');
  await p.locator('.research-form button[type=submit]').click();
  await p.waitForFunction(()=>document.querySelector('.research-save-status').textContent==='已儲存研究卡');
  await reload(p);await editor(p);
  assert.equal(await p.locator('#rc-thesis').inputValue(),'由標準零件轉為高附加價值產品');
  assert.match(await p.locator('#rc-counter_evidence').inputValue(),/<img/);
  assert.equal(await p.locator('.research-form img').count(),0);
  assert.match(await text(p,'.research-due'),/已到驗證日期/);
  assert.equal(await p.locator('#w-note').inputValue(),'模擬筆記');
});
task('R27','儲存失敗仍保留草稿並可重試','不誤報成功；切換詳情仍能回到草稿',[],{},async(p)=>{
  await editor(p);await p.locator('#rc-thesis').fill('尚待驗證的論點');
  await p.evaluate(()=>__errors.push('research_cards'));
  await p.locator('.research-form button[type=submit]').click();
  await p.waitForFunction(()=>document.querySelector('.research-save-status').textContent.includes('儲存失敗'));
  await p.evaluate(()=>__errors=[]);await p.keyboard.press('Escape');
  await editor(p,'FINB');assert.equal(await p.locator('#rc-thesis').inputValue(),'');await p.keyboard.press('Escape');
  await editor(p);assert.equal(await p.locator('#rc-thesis').inputValue(),'尚待驗證的論點');
  await p.locator('.research-form button[type=submit]').click();
  await p.waitForFunction(()=>document.querySelector('.research-save-status').textContent==='已儲存研究卡');
});
task('R28','台股研究卡以獨立市場儲存','台股研究卡可保存且缺歷史時不顯示連續成長',[],{},async(p)=>{
  await p.locator('[data-market=tw]').click();await p.locator('[data-tab=twresearch]').click();
  assert.equal(await p.locator('[data-category=priority]').getAttribute('aria-pressed'),'true');
  assert.equal(await p.locator('.research-candidate').count(),0);
  await p.locator('[data-category=incomplete]').click();await p.locator('[data-research-ticker="2330"]').click();
  await p.locator('#rc-thesis').waitFor();await p.locator('#rc-thesis').fill('台股研究');
  await p.locator('.research-form button[type=submit]').click();
  await p.waitForFunction(()=>document.querySelector('.research-save-status').textContent==='已儲存研究卡');
  assert.equal(await p.evaluate(()=>__data.research_cards[0].market),'tw');
});
task('R29','研究卡資料表不可用時仍能看榜單','載入錯誤可重試，不顯示空卡冒充已載入',[],{errors:['research_cards']},async(p)=>{
  await stock(p,'ROBT');await p.locator('.research-editor summary').click();
  await p.locator('.research-form-host button').waitFor();
  assert.match(await text(p,'.research-form-host'),/暫時無法載入/);
  assert.equal(await p.locator('#rc-thesis').count(),0);
  await p.evaluate(()=>__errors=[]);await p.locator('.research-form-host button').click();
  await p.locator('#rc-thesis').waitFor();
});
task('R30','手機深色模式研究卡可操作','320px 不橫向溢出、可儲存論點',[],{width:320,height:720,dark:true},async(p)=>{
  await editor(p);await p.locator('#rc-thesis').fill('手機研究');
  await p.locator('.research-form button[type=submit]').click();
  await p.waitForFunction(()=>document.querySelector('.research-save-status').textContent==='已儲存研究卡');
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.ok(await p.locator('#drawer').evaluate(el=>el.scrollWidth<=el.clientWidth));
  if(process.env.RESEARCH_SCREENSHOTS){await p.screenshot({path:require('node:path').join(process.env.RESEARCH_SCREENSHOTS,'research-mobile.png')});}
});
task('R31','雷達可切回榜單與重載','切換不遺失原榜單或隱藏面板狀態',[],{},async(p)=>{
  await p.locator('[data-tab=research]').click();await p.locator('[data-category=observe]').click();
  if(process.env.RESEARCH_SCREENSHOTS){await p.screenshot({path:require('node:path').join(process.env.RESEARCH_SCREENSHOTS,'research-desktop.png'),fullPage:true});}
  await p.locator('[data-tab=main]').click();assert.ok(await p.locator('#tbl-stock').isVisible());
  assert.equal(await p.locator('#research').isVisible(),false);
  await p.locator('[data-tab=research]').click();await p.reload();await p.locator('.research-heading').waitFor();
  assert.ok(await p.locator('#research').isVisible());
});
task('R32','離開榜單的研究卡仍可更新','到期的私人研究卡優先顯示，缺行情仍可閱讀原論點',[],{},async(p)=>{
  await p.evaluate(()=>{
    __data.research_cards=[{market:'us',ticker:'OLD',status:'watching',thesis:'保留原研究',review_on:'2026-10-01'},
      {market:'us',ticker:'LATER',status:'researching',thesis:'下月再看',review_on:'2026-11-01'},
      {market:'tw',ticker:'2330',status:'researching',thesis:'另一市場',review_on:'2026-10-01'}];
  });
  await p.locator('[data-tab=research]').click();await p.locator('[data-saved-ticker=OLD]').waitFor();
  assert.equal(await p.locator('.research-saved-card').count(),2);
  assert.equal(await p.locator('.research-saved-card').first().getAttribute('data-saved-ticker'),'OLD');
  assert.match(await p.locator('[data-saved-ticker=OLD]').innerText(),/已到驗證日期.*本次榜單未收錄/);
  await p.locator('[data-saved-ticker=OLD]').click();await p.locator('#rc-thesis').waitFor();
  assert.equal(await p.locator('#rc-thesis').inputValue(),'保留原研究');
  await p.locator('#rc-status').selectOption('rejected');
  assert.equal(await p.locator('.research-form .research-due').innerText(),'');
  await p.locator('.research-form button[type=submit]').click();
  await p.waitForFunction(()=>document.querySelector('.research-save-status').textContent==='已儲存研究卡');
});
task('R33','無登入狀態不提供私人研究卡編輯','不能用空白卡冒充可儲存的私人內容',[],{},async(p)=>{
  await p.evaluate(()=>__signedIn=false);
  await stock(p,'ROBT');await p.locator('.research-editor summary').click();
  await p.waitForFunction(()=>document.querySelector('.research-form-host').textContent.includes('請先登入'));
  assert.equal(await p.locator('#rc-thesis').count(),0);
});

task('I34','台股詳情可用鍵盤開啟研究卡','Tab 依序經過外部連結後可到研究卡展開鈕',[],{},async(p)=>{
  await p.locator('[data-market=tw]').click();await p.locator('#t-q').fill('2330');await settle(p);
  await p.locator('#tbl-tw .tabulator-row').first().locator('[tabulator-field=score]').click();
  await p.locator('#drawer.open').waitFor();
  await p.locator('#drawer .d-links a').last().focus();await p.keyboard.press('Tab');
  assert.equal(await p.locator('.research-editor summary').evaluate(el=>el===document.activeElement),true,'Tab 跳過研究卡，回到關閉按鈕');
  await p.keyboard.press('Enter');await p.locator('#rc-thesis').waitFor();
});
task('I35','雷達內儲存後返回即可看到研究卡','儲存成功後我的研究立即更新',[],{},async(p)=>{
  await p.locator('[data-tab=research]').click();await p.locator('[data-category=observe]').click();
  await p.locator('[data-research-ticker=ROBT]').click();await p.locator('#rc-thesis').waitFor();
  await p.locator('#rc-thesis').fill('返回雷達可見的新論點');
  await p.locator('.research-form button[type=submit]').click();
  await p.waitForFunction(()=>document.querySelector('.research-save-status').textContent==='已儲存研究卡');
  await p.keyboard.press('Escape');
  await p.locator('[data-saved-ticker=ROBT]').waitFor();
  assert.match(await text(p,'.research-saved-body'),/返回雷達可見的新論點/);
});
task('I36','雷達依今天的日期判斷基本面過期','已超過 7 天的基本面不可沿用評分當天的舊年齡',[],{},async(p)=>{
  await p.evaluate(()=>{
    const r=__data.latest_board[0];r.rs_6m=-.1;r.fundamentals_fetched_at='2026-10-09T00:00:00Z';r.fundamentals_age_days=7;
  });
  await p.locator('#reload').click();await p.waitForFunction(()=>!document.querySelector('#reload').disabled);
  await p.locator('[data-tab=research]').click();
  assert.equal(await p.locator('[data-research-ticker=FINB]').count(),0,'基本面已取得 9 天，仍出現在優先研究');
  await p.locator('[data-category=incomplete]').click();
  assert.ok(await p.locator('[data-research-ticker=FINB]').isVisible());
});

task('I37','首次重建期間標示舊版榜單','過渡資料維持可讀，但不能進入優先研究',[],{},async(p)=>{
  await p.evaluate(()=>{
    __data.latest_board.forEach(r=>{r.batch_id=null;r.scoring_version='legacy-unverified';r.published_at=null;});
  });
  await p.locator('#reload').click();await p.waitForFunction(()=>!document.querySelector('#reload').disabled);
  await p.locator(rows).first().waitFor();
  assert.ok(await count(p)>0);
  assert.match(await text(p,'#banner'),/舊版美股榜單.*尚未通過.*完整批次/);
  await p.locator('[data-tab=research]').click();
  assert.equal(await p.locator('[data-research-ticker]').count(),0);
  await p.locator('[data-category=incomplete]').click();
  assert.ok(await p.locator('[data-research-ticker=FINB]').isVisible());
});

task('L38','數字欄與表頭對齊、風險標記在桌機可見','1440px 下數字靠右，且看得到風險標記',[],{},async(p)=>{
  const gaps=await p.evaluate(()=>['rev_yoy','mkt_cap'].map(f=>{const c=document.querySelector(`#tbl-stock .tabulator-row [tabulator-field=${f}]`);const r=document.createRange();r.selectNodeContents(c);return c.getBoundingClientRect().right-r.getBoundingClientRect().right;}));
  assert.ok(gaps.every(g=>g>=0&&g<=14),`數字沒有靠右：${gaps}`);
  assert.ok(await p.locator('#tbl-stock .tabulator-row [tabulator-field=flags]').first().isVisible());
  assert.ok(await p.evaluate(()=>document.querySelector('#tbl-stock .tabulator-row').getBoundingClientRect().top<400),'第一檔股票太低');
});
task('L39','手機點台股代號開啟詳情','點代號不會跳到外部網站；可加入自選與寫筆記',[],{width:390,height:844},async(p)=>{
  await p.locator('[data-market=tw]').click();
  await p.locator('#tbl-tw .tabulator-row .cell-name b').first().click();await p.locator('#drawer.open').waitFor();
  assert.equal(await title(p),'2330');assert.equal(p.url().startsWith('https://usability.test/'),true);
  assert.match(await text(p,'#drawer-body'),/大跌風險[\s\S]*過熱[\s\S]*其他標籤[\s\S]*法人買超/);
  await p.locator('#w-toggle').click();await p.waitForFunction(()=>__data.user_watch.some(r=>r.ticker==='2330'));
});
task('L40','手機熱度圖與首屏','所有面向不需橫向捲動；首屏至少看得到五檔',[],{width:390,height:844},async(p)=>{
  const seen=await p.evaluate(()=>[...document.querySelectorAll('#tbl-stock .tabulator-row')].filter(r=>r.getBoundingClientRect().bottom<=innerHeight).length);
  assert.ok(seen>=5,`首屏只有 ${seen} 檔`);
  await p.locator('[data-tab=heat]').click();
  assert.ok(await p.locator('.heat-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth));
});

let browser;
const assets = new Map();
const volumeSeries = n => Array.from({length:n},(_,i)=>[new Date(Date.UTC(2026,8,1+i)).toISOString().slice(0,10),100+i,i===n-1?3000000:1000000]);
task('U90','台股詳情顯示成交量（張）與倍數','量以張顯示，最新一日是前 20 日平均的 3 倍',['開啟 2330 詳情'],{link:'#t=2330'},async(p)=>{
  await p.locator('#drawer-close').click();
  await p.evaluate(s=>{__data.tw_price_series=[{ticker:'2330',series:s}];},volumeSeries(30));
  await p.locator('.tabulator-row:visible',{hasText:'2330'}).first().click();
  await p.locator('#volume-box canvas').waitFor();
  const t=await text(p,'#volume-box');
  assert.match(t,/3,000 張/);assert.match(t,/1,000 張/);assert.match(t,/3\.00 倍/);
});
task('U91','舊資料沒有成交量時說明原因','價格圖照常顯示，成交量區說明尚未更新',['開啟只有收盤價的美股詳情'],{},async(p)=>{
  await stock(p,'FINB');await p.locator('#chart-price canvas').waitFor();
  assert.match(await text(p,'#volume-box'),/下一次每日更新後會出現/);
});

const tvConfig=async(p)=>{await p.locator('#tv-box').scrollIntoViewIfNeeded();await p.locator('#tv-box script').waitFor({state:'attached'});return p.locator('#tv-box script').evaluate(e=>({src:e.src,...JSON.parse(e.textContent)}));};
task('U92','個股詳情嵌入 TradingView K 線圖','美股直接嵌入並保留 TradingView 標示；上市股不能嵌入，只給連結',['開啟美股詳情','開啟 2330 詳情'],{},async(p)=>{
  await stock(p,'FINB');const c=await tvConfig(p);
  assert.equal(c.symbol,'FINB');assert.match(c.src,/^https:\/\/s3\.tradingview\.com\/external-embedding\//);
  assert.match(await text(p,'#tv-box'),/TradingView/);
  await p.locator('#drawer-close').click();await p.locator('[data-market=tw]').click();
  await p.locator('.tabulator-row:visible',{hasText:'2330'}).first().click();
  assert.equal(await p.locator('#tv-box').count(),0);
  await p.locator('#tv-fin').scrollIntoViewIfNeeded();await p.locator('#tv-fin script').waitFor({state:'attached'});
  assert.equal(await p.locator('#tv-fin script').evaluate(e=>JSON.parse(e.textContent).symbol),'TWSE:2330');
  assert.equal(await p.locator('#drawer-body a[href*="symbol=TWSE%3A2330"]').count(),1);
});
task('U93','台股榜單重建期間仍可查個股圖','沒有榜單時出現查詢框，上櫃股開啟嵌入圖表',['切到台股','輸入公司名稱','點選結果'],{},async(p)=>{
  await p.evaluate(()=>{__data.tw_latest_board=[];__data.tw_entities=[{ticker:'2330',name:'台積電',exchange:'TWSE'},{ticker:'6488',name:'環球晶',exchange:'TPEx'}];});
  await p.locator('#reload').click();await settle(p);await p.locator('[data-market=tw]').click();
  assert.match(await text(p,'#banner'),/重新累積中/);assert.equal(await p.locator('.board:visible').count(),0);
  await p.locator('#tw-screener').scrollIntoViewIfNeeded();await p.locator('#tw-screener script').waitFor({state:'attached'});
  assert.equal(await p.locator('#tw-screener script').evaluate(e=>JSON.parse(e.textContent).market),'taiwan');
  await p.locator('#tw-find-q').fill('環球');await p.locator('[data-t="6488"]').click();
  const c=await tvConfig(p);assert.equal(c.symbol,'TPEX:6488');assert.equal(c.timezone,'Asia/Taipei');
  await p.keyboard.press('Escape');await p.locator('[data-tab=twreport]').click();assert.equal(await p.locator('#tw-finder:visible').count(),0);
  await p.locator('[data-market=us]').click();await settle(p);assert.ok(await p.locator('.board:visible').count());
});

task('U94','台股暫行榜','主榜空缺時顯示並標明暫行；點股票開圖；主榜恢復後不顯示',['切到台股','展開全部','點股票'],{},async(p)=>{
  await p.evaluate(()=>{const d=new Date().toISOString().slice(0,10);window.__twb=__data.tw_latest_board;__data.tw_latest_board=[];
    __data.tw_interim_board=Array.from({length:25},(_,i)=>({as_of:d,ticker:String(6400+i),name:i?'測試'+i:'<b>甲</b>',exchange:'TPEx',sector:'半導體業',ym:'11511',rank:i+1,score:90-i,price:50,mkt_cap:5e9,dollar_vol:3e7,rev_yoy:.8,rev_cum_yoy:.4,ret_20d:null,price_days:3}));});
  await p.locator('#reload').click();await settle(p);await p.locator('[data-market=tw]').click();
  const t=await text(p,'#tw-interim');assert.match(t,/暫行・未驗證/);assert.match(t,/2026 年 11 月/);assert.match(t,/<b>甲<\/b>/);assert.doesNotMatch(t,/近 20 日/);
  assert.equal(await p.locator('.interim tbody tr').count(),20);await p.locator('#interim-more').click();assert.equal(await p.locator('.interim tbody tr').count(),25);
  if(process.env.SHOT)for(const [n,w] of [['d',1280],['m',390]]){await p.setViewportSize({width:w,height:900});await p.evaluate(()=>scrollTo(0,0));await settle(p);await p.screenshot({path:`${process.env.SHOT}-${n}.png`});}
  await p.locator('.interim [data-t="6401"]').click();assert.equal((await tvConfig(p)).symbol,'TPEX:6401');await p.keyboard.press('Escape');
  await p.locator('[data-tab=twwatch]').click();assert.equal(await p.locator('#tw-interim:visible').count(),0);
  await p.evaluate(()=>{__data.tw_latest_board=__twb;});await p.locator('#reload').click();await settle(p);await p.locator('[data-tab=tw]').click();assert.equal(await p.locator('#tw-interim:visible').count(),0);
});

task('U60','在榜天數與離榜原因','主榜顯示連續天數；觀察清單顯示離榜日，詳情說明原因；資料不同天時不顯示',['看主榜的在榜欄','開啟詳情','到觀察清單看離榜股票'],{width:1480},async(p,o)=>{
  const cell=(t)=>p.locator(rows,{hasText:t}).locator('[tabulator-field=tenure]').innerText();
  assert.equal(await cell('FINB'),'12 天');assert.equal(await cell('ROBT'),'≥ 49 天');assert.equal(await cell('MDTX'),'—');
  await p.locator('[tabulator-field=tenure] .tabulator-col-title').first().click();await settle(p);
  o.first=await p.locator(rows).first().innerText();assert.match(o.first,/ROBT/);
  await stock(p,'FINB');o.main=await text(p,'#tenure');assert.match(o.main,/12 個交易日[\s\S]*2026-10-01/);await p.keyboard.press('Escape');await search(p,'');
  await p.locator('[data-tab=watch]').first().click();await settle(p);assert.equal(await cell('WAVE'),'10/15 離榜');
  await stock(p,'WAVE');o.left=await text(p,'#tenure');assert.match(o.left,/分數下降，主要是成長/);assert.match(o.left,/離榜不等於賣出訊號/);
});

task('U61','成績單：失準時段與漏抓率','美股成績單顯示何時失準、抓到大漲股的比例與亂選基準；台股用自己的資料',['開啟美股成績單','切到台股成績單'],{},async(p,o)=>{
  await p.locator('[data-tab=report]').first().click();await p.locator('#rc-extras').waitFor();o.us=await text(p,'#rc-extras');
  assert.match(o.us,/什麼時候失準/);assert.match(o.us,/樣本還不夠/);assert.match(o.us,/大漲股有進主榜\s*10\.0%\s*大跌股有進主榜\s*6\.8%\s*亂選會是\s*7\.9%/);assert.match(o.us,/抓到的大漲股比大跌股多/);
  await p.locator('[data-market=tw]').first().click();await p.locator('[data-tab=twreport]').first().click();await p.waitForFunction(()=>/加權指數/.test(document.querySelector('#rc-extras')?.textContent||''));
  o.tw=await text(p,'#rc-extras');assert.match(o.tw,/踩到的大跌股比大漲股多/);
});

task('U62','標籤顏色只有一種意思','只有大跌風險有琥珀色圓點且排最前；其他標籤是灰字、沒有底色；沒有標籤就留白；詳情附歷史比例',['看主榜標籤欄','開啟詳情','切到台股'],{width:1480},async(p,o)=>{
  const cell=(t)=>p.locator(rows,{hasText:t}).locator('[tabulator-field=flags]');
  assert.equal((await cell('FINB').innerText()).trim(),'');
  assert.match(await cell('SOLR').innerText(),/^過熱\s*負債高\s*\+1$/);assert.match(await cell('MDTX').innerText(),/^現金跑道短\s*基本面待更新$/);
  const look=await cell('SOLR').evaluate(c=>[...c.querySelectorAll('.tag')].map(t=>[getComputedStyle(t).backgroundColor,getComputedStyle(t,'::before').content!=='none',getComputedStyle(t).color]));
  assert.deepEqual(look.map(x=>x[1]),[true,false,false]);assert.ok(look.every(x=>x[0]==='rgba(0, 0, 0, 0)'));assert.equal(look[1][2],look[2][2]);
  await stock(p,'SOLR');o.risk=await text(p,'#tags');assert.match(o.risk,/過去 24 份榜單.*60%（主榜平均 40%）/);assert.match(o.risk,/不是賣出訊號/);await p.keyboard.press('Escape');
  await stock(p,'MDTX');assert.doesNotMatch(await text(p,'#tags'),/份榜單/);await p.keyboard.press('Escape');
  await p.locator('[data-market=tw]').first().click();await settle(p);
  assert.match(await p.locator('#tbl-tw .tabulator-row',{hasText:'2330'}).locator('[tabulator-field=flags]').innerText(),/^過熱\s*法人買超\s*\+2$/);
});
task('U63','手機也看得到大跌風險','390px 沒有標籤欄，代號旁顯示琥珀色圓點與文字，不撐破版面',[],{width:390,height:844},async(p)=>{
  const tag=p.locator(rows,{hasText:'SOLR'}).locator('.m-risk');assert.equal(await tag.innerText(),'過熱');assert.ok(await tag.isVisible());
  assert.equal(await p.locator(rows,{hasText:'FINB'}).locator('.m-risk').count(),0);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});

task('U92','市場情緒顯示台股成交與參與者','八張卡片都有數字、「其他」不寫成散戶、點太少的序列說明累積中',['開啟市場情緒'],{},async(p)=>{
  await p.evaluate(()=>{const add=(s,n,v)=>Array.from({length:n},(_,i)=>({series_id:s,as_of:new Date(Date.UTC(2026,8,1+i)).toISOString().slice(0,10),value:v+i,label:null}));
    __data.macro_status=[];__data.macro_series=[...add('tw_turnover',25,7000),...add('otc_sh_foreign',8,30),...add('otc_sh_trust',8,5),...add('otc_sh_dealer',8,1),...add('otc_sh_other',8,40),...add('tw_retail_m',1,50),...add('tw_foreign_m',1,38),...add('otc_daytrade',8,40),...add('tw_margin',8,850),...add('tw_breadth',8,30),...add('tx_foreign',8,-90000),...add('tmf_ls',1,31)];});
  await p.locator('[data-market=macro]').click();await p.locator('#macro-flow').waitFor();
  const t=await text(p,'#macro-flow');
  assert.match(t,/7,024 億/);assert.match(t,/前 20 日平均的 1\.00 倍/);assert.match(t,/其他 47\.0%/);assert.match(t,/國內法人 12\.0%/);assert.match(t,/歷史累積中：目前 1 天/);
  assert.equal(await p.locator('#macro-flow canvas').count(),6);
});

before(async () => {
  const dir = process.env.USABILITY_ASSETS;
  const tableDir = dir || path.dirname(require.resolve('tabulator-tables'));
  const chartDir = dir || path.dirname(require.resolve('chart.js'));
  const sources = [
    ['https://cdn.jsdelivr.net/npm/tabulator-tables@6.3.0/dist/js/tabulator.min.js', path.join(tableDir, 'tabulator.min.js')],
    ['https://cdn.jsdelivr.net/npm/tabulator-tables@6.3.0/dist/css/tabulator_simple.min.css', dir ? path.join(dir, 'tabulator_simple.min.css') : path.join(tableDir, '../css/tabulator_simple.min.css')],
    ['https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.js', path.join(chartDir, 'chart.umd.js')],
  ];
  for (const [url, file] of sources) assets.set(url, fs.readFileSync(file));
  browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE || undefined });
});
after(async () => { await browser?.close(); });

for (const t of tasks) test(`${t.id}: ${t.title}`, async () => {
  const opts = t.opts;
  const context = await browser.newContext({ viewport: { width: opts.width || 1440, height: opts.height || 1000 }, colorScheme: opts.dark ? 'dark' : 'light' });
  try {
    const p = await context.newPage();
    p.setDefaultTimeout(5000);
    await p.clock.setFixedTime(new Date('2026-10-18T15:50:00Z'));
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.addInitScript(fixture, opts);
    await p.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (assets.has(url.href)) return route.fulfill({ body: assets.get(url.href), contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
      if (url.hostname !== 'usability.test') return route.fulfill({ body: '', contentType: 'text/javascript' });
      const file = url.pathname.slice(1) || 'index.html';
      if (file === 'config.js') return route.fulfill({ contentType: 'text/javascript', body: "window.APP_CONFIG={SUPABASE_URL:'https://offline.invalid',SUPABASE_ANON_KEY:'dummy',REQUIRE_LOGIN:true};" });
      return route.fulfill({ body: fs.readFileSync(path.join(repo, 'docs', file)), contentType: file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' });
    });
    await p.goto('https://usability.test/' + (opts.link || ''));
    if (opts.login) await p.locator('#login').waitFor({ state: 'visible' });
    else if (opts.link) await p.locator('#drawer.open').waitFor();
    else await p.locator(rows).first().waitFor();
    await settle(p);
    const observed = {};
    await t.run(p, observed);
    assert.ok(!observed.friction, observed.friction);
    assert.deepEqual(errors, [], 'Unhandled browser exceptions');
  } finally {
    await context.close();
  }
});
