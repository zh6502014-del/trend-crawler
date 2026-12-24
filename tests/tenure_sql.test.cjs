// 連續在榜天數與離榜原因 in a real PostgreSQL engine. Run: node --test tests/tenure_sql.test.cjs
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const read=p=>fs.readFileSync(path.join(__dirname,'../supabase',p),'utf8');
let db;
before(async()=>{
  db=new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create function auth.uid() returns uuid language sql as $$ select null::uuid $$;`);
  await db.exec(read('schema.sql'));await db.exec(read('schema_tw.sql'));
  await db.exec(read('migrations/20261224_board_tenure.sql'));await db.exec(read('migrations/20261224_board_tenure.sql'));
});
after(async()=>await db.close());
const OK={price:50,dollar_vol:5e7,mkt_cap:5e9};
async function row(day,ticker,board,score,o={}){
  const p={growth:60,validated:60,accessibility:60,attention:20,flags:[],...OK,...o};
  await db.query('insert into tw_entities(ticker,name) values ($1,$1) on conflict do nothing',[ticker]);
  await db.query('insert into tw_scores(ticker,as_of,board,rank,score,growth,validated,accessibility,attention,flags) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[ticker,day,board,o.rank||1,score,p.growth,p.validated,p.accessibility,p.attention,p.flags]);
  await db.query('insert into tw_signals(ticker,as_of,price,dollar_vol,mkt_cap) values ($1,$2,$3,$4,$5)',[ticker,day,p.price,p.dollar_vol,p.mkt_cap]);
}
const get=async t=>(await db.query("select *,since::text s,last_on::text l,left_on::text o,as_of::text a from tw_board_tenure where ticker=$1",[t])).rows[0];
test('counts consecutive board days and explains each way of leaving',async()=>{
  const D=['2026-12-17','2026-12-18','2026-12-21','2026-12-22'];               // a weekend in between does not break a streak
  for(const d of D)await row(d,'1000','tw_main',90);                              // always on
  for(const d of D)await row(d,'1001','tw_main',d===D[3]?55:50);                  // sets the cut line: 50, then 55
  await row(D[0],'1002','tw_main',70);await row(D[1],'1002','tw_watch',45);await row(D[2],'1002','tw_main',70);await row(D[3],'1002','tw_main',71); // came back
  const main=async(t,s,o)=>{for(const d of D.slice(0,3))await row(d,t,'tw_main',s,o);};
  await main('2001',60);await row(D[3],'2001','tw_watch',40,{growth:20,validated:55});       // own score fell, growth most
  await main('2002',52);await row(D[3],'2002','tw_watch',52);                                // score held, the line rose
  await main('2003',52);await row(D[3],'2003','tw_watch',55);                                // tied with the last name
  await main('2004',60);await row(D[3],'2004','tw_watch',58,{dollar_vol:9e6});
  await main('2005',60);await row(D[3],'2005','tw_watch',58,{price:9.9});
  await main('2006',60);await row(D[3],'2006','tw_watch',58,{mkt_cap:1.5e9});
  await main('2007',60);await row(D[3],'2007','tw_watch',58,{mkt_cap:3.3e11});
  await main('2008',60);await row(D[3],'2008','tw_watch',58,{flags:['stale_revenue']});
  await main('2009',60);                                                                      // no row at all that day
  await main('2010',60);await row(D[3],'2010','tw_watch',56,{attention:60});                  // passes every gate and beats the line
  await main('2011',60,{attention:10});await row(D[3],'2011','tw_watch',42,{attention:90});
  const a=await get('1000');
  assert.deepEqual([a.on_board,a.days,a.s,a.capped,a.days_20,a.reason,a.o,a.a],[true,4,D[0],true,4,null,null,D[3]]);
  const b=await get('1002');
  assert.deepEqual([b.on_board,b.days,b.s,b.capped,b.days_20],[true,2,D[2],false,3]);
  const why=async t=>{const r=await get(t);assert.deepEqual([r.on_board,r.days,r.l,r.o,r.days_off],[false,3,D[2],D[3],1],t);return [r.reason,r.driver];};
  assert.deepEqual(await why('2001'),['score','growth']);
  assert.equal((await why('2002'))[0],'outranked');assert.equal((await why('2003'))[0],'outranked');
  for(const [t,r] of [['2004','volume'],['2005','price'],['2006','cap_low'],['2007','cap_high'],['2008','data'],['2009','no_data'],['2010','other']])assert.equal((await why(t))[0],r,t);
  assert.deepEqual(await why('2011'),['score','attention']);
  assert.equal(await get('9999'),undefined);
});
test('names that left more than 10 board days ago are dropped',async()=>{
  for(let i=1;i<=9;i++)await row(`2027-01-${String(i).padStart(2,'0')}`,'1000','tw_main',90);
  assert.equal((await get('2001')).days_off,10);
  await row('2027-01-10','1000','tw_main',90);
  assert.equal(await get('2001'),undefined);assert.equal((await get('1000')).days,14);
});
test('US view ignores days saved before the 150-name limit; access is read-only and signed-in only',async()=>{
  await db.exec(`insert into entities(ticker,name) select 'T'||i,'x' from generate_series(1,151) i;
    insert into scores(ticker,as_of,board,rank,score) select 'T'||i,'2026-10-13','main',i,90 from generate_series(1,151) i;
    insert into scores(ticker,as_of,board,rank,score) values ('T1','2026-10-14','main',1,90);`);
  const r=(await db.query("select days,since::text s,capped from board_tenure")).rows;
  assert.deepEqual(r,[{days:1,s:'2026-10-14',capped:true}]);
  for(const v of ['board_tenure','tw_board_tenure']){
    await db.exec('set role authenticated');await db.query(`select * from ${v}`);
    await db.exec('set role anon');await assert.rejects(db.query(`select * from ${v}`),/permission denied/);
    await db.exec('reset role');
  }
});
