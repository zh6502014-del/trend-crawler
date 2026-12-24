import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { syncRichMenus, MENU, MENU_TW, menuAreas, MENU_W, MENU_H } from '../supabase/functions/line-webhook/richmenu.ts';
import { parseCommand, run } from '../supabase/functions/line-webhook/index.ts';
import { resolveInput } from '../supabase/functions/line-webhook/assistant.ts';

function fakeLine(initial = true) {
  const aliases = initial ? {'trend-us':'old-us','trend-tw':'old-tw'} : {};
  const menus = [], contents = new Map(), calls = [];
  let personal = initial ? 'old-tw' : null, defaultId = 'old-us';
  const ok = (x) => new Response(JSON.stringify(x));
  const fetcher = async (url, options = {}) => {
    const path = new URL(url).pathname.slice('/v2/bot/'.length), method = options.method || 'GET';
    calls.push([method,path]);
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
    if (path === 'richmenu/list') return ok({richmenus:menus});
    if (path === 'richmenu/alias/list') return ok({aliases:Object.entries(aliases).map(([richMenuAliasId,richMenuId])=>({richMenuAliasId,richMenuId}))});
    if (path === 'richmenu' && method === 'POST') {
      assert.ok(body.areas.every(a=>a.action.type !== 'richmenuswitch' || aliases[a.action.richMenuAliasId]));
      const id='menu-'+(menus.length+1); menus.push({...body,richMenuId:id}); return ok({richMenuId:id});
    }
    const image = /^richmenu\/(menu-\d+)\/content$/.exec(path);
    if (image) {
      if (method === 'POST') { contents.set(image[1],body); return ok({}); }
      return contents.has(image[1]) ? new Response(contents.get(image[1])) : new Response('',{status:404});
    }
    if (path === 'richmenu/alias') {aliases[body.richMenuAliasId]=body.richMenuId;return ok({});}
    if (path.startsWith('richmenu/alias/')) {aliases[path.split('/').at(-1)]=body.richMenuId;return ok({});}
    if (path === 'user/all/richmenu') return ok({richMenuId:defaultId});
    if (path.startsWith('user/all/richmenu/')) {defaultId=path.split('/').at(-1);return ok({});}
    if (path === 'user/U1/richmenu') return personal ? ok({richMenuId:personal}) : new Response('',{status:404});
    if (path.startsWith('user/U1/richmenu/')) {personal=path.split('/').at(-1);return ok({});}
    throw new Error('Unexpected LINE call '+method+' '+path);
  };
  return {fetcher, aliases, menus, calls, contents};
}
const options = {token:'test-token',owner:'U1',images:{us:new Uint8Array([1,2,3]),tw:new Uint8Array([4,5,6])}};

test('deployment updates the higher-priority personal menu and preserves Taiwan selection',async()=>{
  const f=fakeLine();
  const result=await syncRichMenus(f.fetcher,options);
  assert.equal(result.ownerMarket,'tw'); assert.equal(result.verified,true);
  assert.ok(f.calls.some(([m,p])=>m==='POST' && p==='user/U1/richmenu/'+result.menus.tw));
  assert.equal(f.aliases['trend-tw'],result.menus.tw);
  await syncRichMenus(f.fetcher,options);
  assert.equal(f.menus.length,2,'same images and actions must not create duplicate menus');
  assert.ok(!f.calls.some(([m])=>m==='DELETE'),'retain prior menus for rollback');
});

test('first install bootstraps aliases; failed uploads do not switch the current menu',async()=>{
  const first=fakeLine(false);
  await syncRichMenus(first.fetcher,options);
  assert.equal(first.menus.length,4);
  const f=fakeLine();
  const broken=async(url,opt)=>opt.method==='POST' && url.includes('api-data') ? new Response('',{status:500}) : f.fetcher(url,opt);
  await assert.rejects(syncRichMenus(broken,options),/HTTP 500/);
  assert.equal(f.aliases['trend-us'],'old-us'); assert.equal(f.aliases['trend-tw'],'old-tw');
  assert.ok(!f.calls.some(([m,p])=>m==='POST' && p.startsWith('user/')));
  await syncRichMenus(f.fetcher,options); // recover from an incomplete image upload
});

test('all visible menu entries resolve, including no-current-stock guidance',async()=>{
  const db={ownerId:async()=>'owner',get:async()=>[]};
  for(const text of [...MENU,...MENU_TW]) assert.notEqual((await resolveInput(text,parseCommand,db,{market:'tw'})).cmd,'unknown',text);
  assert.equal((await resolveInput(MENU[0],parseCommand,db,{market:'tw'})).tw,false);
  assert.deepEqual(await resolveInput('個股解讀',parseCommand,db,{ticker:'2330'}),{cmd:'explain',ticker:'2330'});
  const out=await run(await resolveInput('個股解讀',parseCommand,db),db,{});
  assert.match(out[0].text,/解讀 2330/);
  const more=await resolveInput('更多功能',parseCommand,db,{market:'tw'});
  assert.equal(more.tw,true);
});

test('checked-in PNG dimensions and complete hit regions match the menu manifest',async()=>{
  for(const file of ['richmenu.png','richmenu_tw.png']) {
    const bytes=await readFile(new URL('../docs/'+file,import.meta.url));
    assert.equal(bytes.readUInt32BE(16),MENU_W); assert.equal(bytes.readUInt32BE(20),MENU_H);
    assert.ok(bytes.length < 1024*1024);
  }
  assert.equal(menuAreas(MENU).reduce((n,a)=>n+a.bounds.width*a.bounds.height,0),MENU_W*MENU_H);
});

test('mobile touch regions have room for a fingertip and no gaps or overlapping targets',()=>{
  const areas=menuAreas(MENU);
  // At a narrow 360px phone width even market tabs must remain at least 44px high.
  const scale=360/MENU_W;
  for(const {bounds:b} of areas) {
    assert.ok(b.width*scale>=44 && b.height*scale>=44);
    assert.ok(Object.values(b).every(Number.isInteger));
    assert.ok(b.x>=0 && b.y>=0 && b.x+b.width<=MENU_W && b.y+b.height<=MENU_H);
  }
  const hit=(x,y)=>areas.filter(({bounds:b})=>x>=b.x && x<b.x+b.width && y>=b.y && y<b.y+b.height);
  // Probe centers and all corners: seams and right/bottom edges must select exactly one action.
  for(const area of areas) {
    const b=area.bounds;
    for(const x of [b.x, b.x+Math.floor(b.width/2), b.x+b.width-1])
      for(const y of [b.y, b.y+Math.floor(b.height/2), b.y+b.height-1])
        assert.deepEqual(hit(x,y),[area]);
  }
  for(let i=0;i<areas.length;i++) for(let j=i+1;j<areas.length;j++) {
    const a=areas[i].bounds,b=areas[j].bounds;
    assert.ok(Math.min(a.x+a.width,b.x+b.width)<=Math.max(a.x,b.x) ||
      Math.min(a.y+a.height,b.y+b.height)<=Math.max(a.y,b.y),'touch targets must not overlap');
  }
});

test('a stored image without its metadata chunks is accepted; a changed picture is not',async()=>{
  const read=async(f)=>new Uint8Array(await readFile(new URL('../docs/'+f,import.meta.url)));
  const images={us:await read('richmenu.png'),tw:await read('richmenu_tw.png')};
  const chunks=(b)=>{const out=[];for(let at=8;at<b.length;){const end=at+12+Buffer.from(b).readUInt32BE(at);out.push([String.fromCharCode(...b.subarray(at+4,at+8)),b.subarray(at,end)]);at=end;}return out;};
  const store=(edit)=>{const f=fakeLine();return [f,async(url,opt={})=>f.fetcher(url,opt.body instanceof Uint8Array?{...opt,body:edit(opt.body)}:opt)];};
  const meta=Buffer.from([0,0,0,1,116,69,88,116,65,0,0,0,0]); // one tEXt chunk
  const tagged=Object.fromEntries(Object.entries(images).map(([k,b])=>[k,new Uint8Array(Buffer.concat([b.subarray(0,33),meta,b.subarray(33)]))]));
  const [f,strip]=store((b)=>Buffer.concat([b.subarray(0,8),...chunks(b).filter(([t])=>['IHDR','PLTE','tRNS','IDAT','IEND'].includes(t)).map(([,c])=>c)]));
  assert.equal((await syncRichMenus(strip,{...options,images:tagged})).verified,true);
  await syncRichMenus(strip,{...options,images:tagged});
  assert.equal(f.menus.length,2,'a rerun reuses the stored menus');
  const [,damage]=store((b)=>{const c=Buffer.from(b);c[c.indexOf('IDAT')+200]^=1;return c;});
  await assert.rejects(syncRichMenus(damage,{...options,images:tagged}),/image verification failed/);
});
