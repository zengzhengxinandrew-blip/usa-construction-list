import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const read = p => readFileSync(new URL('../'+p,import.meta.url),'utf8');
const bundle=read('assets/bundle.js'), reports=read('assets/reports.js'), frontend=read('assets/simple.js');
const sample=(tier='P0',name='项目')=>({'层级':tier,'状态':'优先核查','批次':'新增','集团':'测试集团','美国主体或项目':name,'位置或范围':'Austin, TX','公开事实与限制':'建设状态待核','建议核查':'核对许可','事实1':'https://example.com/Project'});
function harness(fetcher,storage=new Map(),preview=null,drafts=new Map()){
  const ids=[...read('index.html').matchAll(/id="([^"]+)"/g)].map(x=>x[1]);
  const elements=Object.fromEntries(ids.map(id=>[id,{value:'',textContent:'',innerHTML:'',disabled:false,events:{},addEventListener(k,fn){this.events[k]=fn;}}]));
  Object.assign(elements['f-max'],{value:'40'});
  const checks=['P0','P1','P2'].map(value=>({value,checked:true,disabled:false,addEventListener(){}}));
  const downloads=['csv','xlsx','zip','summary'].map(k=>elements['dl-'+k]);
  const document={querySelector:s=>elements[s.slice(1)],querySelectorAll:s=>s==='.checks input:checked'?checks.filter(c=>c.checked):s==='.checks input'?checks:s==='.downloads button'?downloads:s==='.form input'?[...checks,...['f-token','f-max','f-states','f-terms'].map(k=>elements[k])]:[]};
  const context=vm.createContext({document,console,TextEncoder,TextDecoder,Uint8Array,Uint32Array,DataView,Set,Map,URL,Blob,AbortController,AbortSignal,DOMException,Date,setTimeout,clearTimeout,fetch:fetcher,
    localStorage:{getItem:k=>drafts.has(k)?drafts.get(k):null,setItem:(k,v)=>drafts.set(k,v),removeItem:k=>drafts.delete(k)},
    sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
  context.window=context;
  if(preview)context.REPORT_PREVIEW=preview;
  vm.runInContext(bundle,context); vm.runInContext(reports,context); vm.runInContext(frontend,context);
  return {context,elements,checks,storage,app:context.SimpleApp,ready:()=>new Promise(resolve=>setImmediate(resolve))};
}
test('bounded pool starts two independent batches and preserves deterministic tier priority',async()=>{
  const pending=new Map(),calls=[];
  const h=harness(async(url,opts)=>{
    if(url.includes('health'))return health();const tier=JSON.parse(opts.body).batch;calls.push(tier);
    return new Promise(resolve=>pending.set(tier,()=>resolve(api([sample(tier,'same project')]))));
  });await h.ready();h.elements['f-token'].value='secret';const running=h.app.run(false);await h.ready();
  assert.deepEqual(calls,['P0','P1']);pending.get('P1')();await h.ready();assert.deepEqual(calls,['P0','P1','P2']);
  pending.get('P2')();await h.ready();pending.get('P0')();await running;
  assert.equal(h.app.state.rows.length,1);assert.equal(h.app.state.rows[0]['层级'],'P0');assert.equal(h.app.state.complete,true);
});
test('serial mode never starts a second batch until the first completes',async()=>{
  const pending=new Map(),calls=[];const h=harness(async(url,opts)=>{
    if(url.includes('health'))return health();const tier=JSON.parse(opts.body).batch;calls.push(tier);return new Promise(resolve=>pending.set(tier,()=>resolve(api([sample(tier,tier)]))));
  });await h.ready();h.elements['f-token'].value='secret';h.elements['f-concurrency'].value='1';const running=h.app.run(false);await h.ready();assert.deepEqual(calls,['P0']);
  pending.get('P0')();await h.ready();assert.deepEqual(calls,['P0','P1']);pending.get('P1')();await h.ready();pending.get('P2')();await running;assert.equal(h.app.state.complete,true);
});
test('authentication failure stops scheduling remaining batches',async()=>{
  const calls=[],h=harness(async(url,opts)=>url.includes('health')?health():(calls.push(JSON.parse(opts.body).batch),Response.json({error:'口令错误'},{status:401})));
  await h.ready();h.elements['f-token'].value='wrong';await h.app.run(false);assert.deepEqual(calls,['P0','P1']);assert.equal(h.app.state.complete,false);
});
test('upstream API credential errors also stop new scheduling behind gateway status',async()=>{
  const calls=[],h=harness(async(url,opts)=>url.includes('health')?health():(calls.push(JSON.parse(opts.body).batch),Response.json({error:'OpenAI key invalid',diagnostics:{upstreamStatus:401}},{status:502})));
  await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);assert.deepEqual(calls,['P0','P1']);
});
test('saved background IDs cannot be discarded by clear or fresh confirmation',async()=>{
  const cfg={tiers:['P0'],concurrency:2,states:[],maxRows:40,cutoff:'2026-12-01T00:00:00Z',skillInstructions:'说明'};
  const storage=new Map([['us-simple-openai-v3',JSON.stringify({rows:[],done:[],logs:[],warns:[],coverage:[],config:cfg,jobs:{P0:'resp_saved'}})]]);
  let calls=0;const h=harness(async url=>url.includes('health')?health():(calls++,api()),storage);await h.ready();h.elements['f-token'].value='secret';
  h.elements.clear.events.click();await h.app.run(false);assert.equal(h.app.state.jobs.P0,'resp_saved');assert.equal(calls,0);assert.equal(h.elements.stop.hidden,false);
  assert.ok(h.elements.status.textContent.includes('后台任务'));
});
test('rendering unchanged state avoids rebuilding the full worksheet and summary',async()=>{
  const h=harness(async url=>url.includes('health')?health():api([sample()]));await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);
  let tableWrites=0,summaryCalls=0;var html=h.elements.preview.innerHTML;
  Object.defineProperty(h.elements.preview,'innerHTML',{get:()=>html,set:v=>{tableWrites++;html=v;}});
  const original=h.context.ReportFiles.summary;h.context.ReportFiles.summary=(...args)=>{summaryCalls++;return original(...args);};
  for(let i=0;i<100;i++)h.app.render();assert.equal(tableWrites,0);assert.equal(summaryCalls,0);
  h.elements['table-search'].value='不存在';h.elements['table-search'].events.input();assert.equal(tableWrites,1);
});
test('poll transport retry reuses the original task ID without a second create',async()=>{
  const calls=[],h=harness(async(url,opts)=>{
    if(url.includes('health'))return health();const body=JSON.parse(opts.body);calls.push(body);
    if(calls.length===1)return Response.json({ok:true,pending:true,responseId:'resp_retry',retryAfterMs:1000});
    if(calls.length===2)throw new TypeError('temporary network failure');return api([sample()]);
  });await h.ready();h.elements['f-token'].value='secret';h.elements.login.events.click();await h.ready();await h.ready();h.checks[1].checked=false;h.checks[2].checked=false;await h.app.run(false);
  assert.equal(calls.length,3);assert.equal(calls.filter(c=>!c.responseId).length,1);assert.equal(calls[2].responseId,'resp_retry');assert.equal(h.app.state.complete,true);
});
test('polling the same pending ID does not repeatedly serialize the whole report',async()=>{
  let polls=0,writes=0;const storage=new Map(),h=harness(async(url,opts)=>{
    if(url.includes('health'))return health();const b=JSON.parse(opts.body);
    if(b.responseId)polls++;
    return polls<2?Response.json({ok:true,pending:true,responseId:'resp_same',retryAfterMs:1000}):api([sample()]);
  },storage);const original=storage.set.bind(storage);storage.set=(k,v)=>{if(k==='us-simple-openai-v3')writes++;return original(k,v);};
  await h.ready();h.elements['f-token'].value='secret';h.checks[1].checked=false;h.checks[2].checked=false;await h.app.run(false);
  assert.equal(polls,2);assert.equal(writes,4);assert.equal(h.app.state.complete,true);
});
test('local latency comparison uses the same three simulated upstream tasks',async t=>{
  async function measure(parallel){
    const h=harness(async(url,opts)=>{if(url.includes('health'))return health();await new Promise(r=>setTimeout(r,100));return api([sample(JSON.parse(opts.body).batch,JSON.parse(opts.body).batch)]);});
    await h.ready();h.elements['f-token'].value='secret';h.elements['f-concurrency'].value=String(parallel);const start=performance.now();await h.app.run(false);return performance.now()-start;
  }
  const serial=await measure(1),parallel=await measure(2);t.diagnostic(JSON.stringify({simulatedTaskMs:100,serialMs:Math.round(serial),parallelMs:Math.round(parallel),reductionPercent:Math.round((1-parallel/serial)*100)}));
});
const health=()=>Response.json({ready:true,llm:'test',search:'test'});
const cloudSnapshot=()=>({taskId:'00000000-0000-4000-8000-000000000001',config:{tiers:['P0'],states:[],extraTerms:[],maxRows:40,concurrency:2,skillInstructions:'云端历史说明',cutoff:'2026-12-01T00:00:00.000Z',cutoffZone:'UTC',reportDate:'2026-12-01',reportTime:'00:00'},rows:[sample('P0','历史云端项目')],done:[{batch:'P0',rows:1}],jobs:{},logs:[],warns:[],coverage:[],complete:true,startedAt:'2026-12-01T00:00:00Z',reportDate:'2026-12-01',reportTime:'00:00',cutoff:'2026-12-01 00:00 UTC'});
const cloudList=s=>Response.json({ok:true,tasks:s?[{id:s.taskId,report_date:s.reportDate,created_at:s.startedAt,status:s.complete?'completed':'pending',row_count:s.rows.length,tiers:'P0'}]:[],total:s?1:0,canUndo:false});
test('stop button stays beside confirmation and is disabled before any run',async()=>{
  const h=harness(async()=>health());await h.ready();assert.equal(h.elements.stop.hidden,false);assert.equal(h.elements.stop.disabled,true);assert.equal(h.elements.stop.textContent,'停止生成');
  assert.ok(read('index.html').indexOf('id="stop"')<read('index.html').indexOf('id="resume"'));
});
test('progress represents completed industries and never fabricates unfinished percentages',async()=>{
  const pending=new Map(),h=harness(async(url,opts)=>{if(url.includes('health'))return health();const tier=JSON.parse(opts.body).batch;return new Promise(resolve=>pending.set(tier,()=>resolve(api([sample(tier,tier)]))));});
  await h.ready();assert.equal(h.elements['run-progress'].hidden,true);h.elements['f-token'].value='secret';const running=h.app.run(false);await h.ready();
  assert.equal(h.elements['run-progress-bar'].value,0);assert.equal(h.elements['run-progress-bar'].max,3);assert.equal(h.elements['run-progress-ratio'].textContent,'0 / 3 · 0%');
  pending.get('P0')();await h.ready();assert.equal(h.elements['run-progress-bar'].value,1);assert.equal(h.elements['run-progress-ratio'].textContent,'1 / 3 · 33%');
  pending.get('P1')();await h.ready();pending.get('P2')();await running;assert.equal(h.elements['run-progress-bar'].value,3);assert.equal(h.elements['run-progress-title'].textContent,'报表生成完成');assert.equal(h.elements['run-progress-ratio'].textContent,'3 / 3 · 100%');
});
test('failed industry leaves progress below 100 percent and preserves results after refresh',async()=>{
  const storage=new Map(),h=harness(async(url,opts)=>url.includes('health')?health():JSON.parse(opts.body).batch==='P1'?Response.json({error:'failed'},{status:502}):api([sample(JSON.parse(opts.body).batch,JSON.parse(opts.body).batch)]),storage);
  await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);assert.equal(h.elements['run-progress-ratio'].textContent,'2 / 3 · 67%');assert.equal(h.elements['run-progress-title'].textContent,'任务未完成');
  const restored=harness(async()=>health(),storage);await restored.ready();assert.equal(restored.elements['run-progress-bar'].value,2);assert.equal(restored.app.state.rows.length,2);assert.equal(restored.elements['dl-xlsx'].disabled,false);
});
test('fresh browser automatically displays latest cloud report and enables download without generation',async()=>{
  const snapshot=cloudSnapshot(),calls=[],h=harness(async url=>{
    calls.push(url);if(url.includes('health'))return Response.json({ready:true,cloudHistory:true});if(url.includes('?'))return cloudList(snapshot);return Response.json({ok:true,snapshot});
  },new Map([['us-simple-token','secret']]));await h.ready();await h.ready();
  assert.equal(h.app.state.rows[0]['美国主体或项目'],'历史云端项目');assert.equal(h.elements['dl-xlsx'].disabled,false);assert.equal(h.elements['f-date'].value,'2026-12-01');assert.equal(calls.some(u=>u.includes('screen')),false);
  assert.ok(h.elements['history-list'].innerHTML.includes('下载 Excel'));assert.ok(h.context.ReportFiles.file('xlsx',h.app.state.rows,h.app.state).data.length>0);
});
test('history stays behind the access password and loads after the field is entered',async()=>{
  let taskCalls=0;const snapshot=cloudSnapshot(),h=harness(async url=>{if(url.includes('health'))return Response.json({ready:true,cloudHistory:true});taskCalls++;return url.includes('?')?cloudList(snapshot):Response.json({ok:true,snapshot});});
  await h.ready();assert.equal(taskCalls,0);h.elements['f-token'].value='secret';h.elements.login.events.click();await h.ready();await h.ready();assert.equal(h.app.state.rows.length,1);assert.equal(taskCalls,2);
});
test('historical files remain downloadable when model credentials are not ready',async()=>{
  const snapshot=cloudSnapshot(),h=harness(async url=>url.includes('health')?Response.json({ready:false,cloudHistory:true}):url.includes('?')?cloudList(snapshot):Response.json({ok:true,snapshot}),new Map([['us-simple-token','secret']]));await h.ready();await h.ready();
  assert.equal(h.elements.start.disabled,true);assert.equal(h.elements['dl-xlsx'].disabled,false);assert.equal(h.app.state.rows.length,1);
});
test('explicit login loads report without generation and logout clears only local display',async()=>{
  const calls=[],snapshot=cloudSnapshot(),h=harness(async url=>{calls.push(url);return url.includes('health')?Response.json({ready:true,cloudHistory:true}):url.includes('?')?cloudList(snapshot):Response.json({ok:true,snapshot});});
  await h.ready();assert.equal(h.elements.start.disabled,true);h.elements['f-token'].value='secret';await h.app.run(false);assert.equal(calls.some(u=>u.includes('screen')),false);
  h.elements.login.events.click();await h.ready();await h.ready();assert.equal(h.elements.login.hidden,true);assert.equal(h.elements.logout.hidden,false);assert.equal(h.app.state.rows.length,1);assert.equal(h.elements.start.disabled,false);
  h.elements.logout.events.click();assert.equal(h.app.state.rows.length,0);assert.equal(h.elements['f-token'].value,'');assert.equal(h.elements.start.disabled,true);assert.equal(h.storage.get('us-simple-token'),'');assert.equal(calls.some(u=>u.includes('/delete')),false);
});
test('wrong password never enables generate button or saves login',async()=>{
  const h=harness(async url=>url.includes('health')?Response.json({ready:true,cloudHistory:true}):Response.json({error:'访问口令不正确'},{status:401}));await h.ready();h.elements['f-token'].value='wrong';h.elements.login.events.click();await h.ready();await h.ready();assert.equal(h.elements.start.disabled,true);assert.equal(h.elements.login.hidden,false);assert.equal(h.storage.get('us-simple-token'),'');assert.ok(h.elements.status.textContent.includes('登录失败'));
});
test('cloud generation creates a server task before submitting selected industries',async()=>{
  let snapshot=null;const calls=[],h=harness(async(url,opts)=>{
    calls.push(url);if(url.includes('health'))return Response.json({ready:true,cloudHistory:true});if(url.includes('?'))return cloudList(snapshot);
    if(url==='api/tasks'){const cfg=JSON.parse(opts.body).config;snapshot={...cloudSnapshot(),config:cfg,reportDate:cfg.reportDate,rows:[],done:[],complete:false};return Response.json({ok:true,snapshot});}
    if(url.includes('screen')){const body=JSON.parse(opts.body);assert.equal(body.taskId,snapshot.taskId);snapshot={...snapshot,rows:[sample()],done:[{batch:'P0',rows:1}],complete:true};return api(snapshot.rows);}
    return Response.json({ok:true,snapshot});
  });await h.ready();h.elements['f-token'].value='secret';h.elements.login.events.click();await h.ready();await h.ready();h.checks[1].checked=false;h.checks[2].checked=false;await h.app.run(false);
  assert.ok(calls.indexOf('api/tasks')<calls.indexOf('api/screen'));assert.equal(h.app.state.complete,true);assert.equal(h.elements['dl-xlsx'].disabled,false);
});
test('date deletion is explicit, authenticated and loads the next remaining report',async()=>{
  let snapshot=cloudSnapshot(),removed=false,deletion;const h=harness(async(url,opts)=>{
    if(url.includes('health'))return Response.json({ready:true,cloudHistory:true});assert.equal(opts.headers['x-screen-token'],'secret');
    if(url.includes('/delete')){deletion=JSON.parse(opts.body);removed=true;return Response.json({ok:true,deleted:1,blocked:0});}
    if(url.includes('?'))return cloudList(removed?null:snapshot);return Response.json({ok:true,snapshot:removed?null:snapshot});
  },new Map([['us-simple-token','secret']]));await h.ready();await h.ready();h.context.confirm=()=>true;h.elements['history-from'].value='2026-12-01';h.elements['history-to'].value='2026-12-01';await h.elements['history-delete'].events.click();
  assert.deepEqual(deletion,{from:'2026-12-01',to:'2026-12-01'});assert.equal(h.app.state.config,null);assert.equal(h.elements['dl-xlsx'].disabled,true);assert.ok(h.elements['history-note'].textContent.includes('已删除 1'));
});
test('declining date deletion does not call the cloud mutation endpoint',async()=>{
  const calls=[],h=harness(async url=>{calls.push(url);return Response.json({ready:true,cloudHistory:true});});await h.ready();h.elements['f-token'].value='secret';h.elements['history-from'].value='2026-12-01';h.context.confirm=()=>false;await h.elements['history-delete'].events.click();assert.equal(calls.some(u=>u.includes('/delete')),false);
});
test('stop button stops the cloud task and keeps partial report downloadable',async()=>{
  let snapshot=null;const calls=[],h=harness(async(url,opts)=>{
    calls.push(url);if(url.includes('health'))return Response.json({ready:true,cloudHistory:true});if(url.includes('?'))return cloudList(snapshot);
    if(url==='api/tasks'){snapshot={...cloudSnapshot(),config:JSON.parse(opts.body).config,rows:[],done:[],complete:false};return Response.json({ok:true,snapshot});}
    if(url.includes('/stop')){snapshot={...snapshot,rows:[sample('P0','停止前已保存的项目')],jobs:{},stop:true};return Response.json({ok:true,snapshot});}
    if(url.includes('screen')){snapshot.jobs={P0:'resp_cloud_stop'};return Response.json({ok:true,pending:true,responseId:'resp_cloud_stop',retryAfterMs:1000});}
    return Response.json({ok:true,snapshot});
  });await h.ready();h.elements['f-token'].value='secret';h.elements.login.events.click();await h.ready();await h.ready();h.checks[1].checked=false;h.checks[2].checked=false;const running=h.app.run(false);await h.ready();await h.ready();
  await h.elements.stop.events.click();await running;assert.ok(calls.some(url=>url.endsWith('/stop')));assert.equal(h.app.state.running,false);assert.equal(h.app.state.rows.length,1);assert.equal(h.elements['dl-xlsx'].disabled,false);assert.equal(h.elements.stop.hidden,false);
});
function api(rows=[]){return Response.json({ok:true,rows,coverage:{queries:['test'],sources:['https://example.com/Project']},warnings:[]});}
test('confirmed run executes every selected batch and exports four formats',async()=>{
  let calls=[];const h=harness(async(url,opts)=>url.includes('health')?health():(calls.push(JSON.parse(opts.body)),api([sample(JSON.parse(opts.body).batch)])));
  await h.ready();h.elements['f-token'].value='secret';
  await h.app.run(false);
  assert.equal(calls.length,3);assert.equal(h.app.state.complete,true);
  // Identity, not tier, defines a project: repeated results are deduplicated.
  assert.equal(h.app.state.rows.length,1);
  for(const kind of ['csv','xlsx','summary','zip']){
    const f=h.context.ReportFiles.file(kind,h.app.state.rows,h.app.state);
    assert.ok(f.data.length>0);assert.ok(f.name.includes(h.app.state.reportDate.replaceAll('-','')));
    assert.equal(h.elements['dl-'+kind].disabled,false);
  }
  assert.ok(calls.every(c=>c.cutoff===calls[0].cutoff&&c.timezone==='UTC'));
  assert.equal(JSON.stringify(h.app.state).includes('secret'),false);
});
test('new confirmation never reuses completed batches or previous scope',async()=>{
  let calls=[];const h=harness(async(url,opts)=>url.includes('health')?health():(calls.push(JSON.parse(opts.body)),api([sample(JSON.parse(opts.body).batch,JSON.parse(opts.body).states.join()||'old')])));
  await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);
  h.elements['f-states'].value='CA';await h.app.run(false);
  assert.equal(calls.length,6);assert.equal(h.app.state.rows.length,1);
  assert.equal(h.app.state.rows[0]['美国主体或项目'],'CA');
});
test('failed batch is persisted and explicit resume retries only incomplete batches',async()=>{
  let failure=true,calls=[];const h=harness(async(url,opts)=>{
    if(url.includes('health'))return health();const b=JSON.parse(opts.body).batch;calls.push(b);
    return b==='P1'&&failure?Response.json({error:'quota'}, {status:502}):api([sample(b,b)]);
  });
  await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);
  assert.equal(h.app.state.complete,false);assert.equal(h.app.state.rows.length,2);
  assert.ok(h.context.ReportFiles.file('zip',h.app.state.rows,h.app.state).name.includes('部分结果'));
  assert.ok(JSON.parse(h.storage.get('us-simple-openai-v3')).done.some(d=>d.error));
  failure=false;await h.app.run(true);
  assert.deepEqual(calls,['P0','P1','P2','P1']);assert.equal(h.app.state.complete,true);
  assert.equal(h.app.state.done.filter(d=>d.error).length,0);
});
test('zero valid records still allows header-only report and coverage download',async()=>{
  const h=harness(async url=>url.includes('health')?health():api());await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);
  assert.equal(h.app.state.complete,true);assert.equal(h.elements['dl-zip'].disabled,false);
  assert.ok(h.elements.status.textContent.includes('没有符合证据要求'));assert.equal(h.elements['run-details'].open,true);
  assert.equal(h.context.ReportFiles.csv([]).trim().split('\n').length,1);
  assert.ok(h.app.summaryText().includes('0 条筛查记录'));
});
test('stop aborts pending fetch; clear is blocked while running; partial data stays saved',async()=>{
  const h=harness(async(url,opts)=>{
    if(url.includes('health'))return health();
    return new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(new DOMException('stopped','AbortError')),{once:true}));
  });await h.ready();h.elements['f-token'].value='secret';const running=h.app.run(false);
  await h.ready();assert.equal(h.elements.clear.disabled,true);assert.equal(h.elements['dl-xlsx'].disabled,true);
  h.elements.clear.events.click();assert.ok(h.app.state.config);
  h.elements.stop.events.click();await running;assert.equal(h.app.state.running,false);assert.equal(h.app.state.complete,false);
  assert.ok(h.app.state.warns.some(w=>w.includes('用户停止')));
});
test('non JSON gateway error becomes retryable partial failure',async()=>{
  const h=harness(async url=>url.includes('health')?health():new Response('<html>gateway</html>',{status:504}));
  await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);
  assert.equal(h.app.state.running,false);assert.equal(h.app.state.complete,false);
  assert.ok(h.app.state.warns[0].includes('非 JSON'));assert.equal(h.elements.resume.disabled,false);
});
test('invalid state, row limit and too many terms never trigger screening',async()=>{
  let calls=0;const h=harness(async url=>url.includes('health')?health():(calls++,api()));await h.ready();h.elements['f-token'].value='secret';
  h.elements['f-states'].value='XX';await h.app.run(false);
  h.elements['f-states'].value='';h.elements['f-max'].value='2.5';await h.app.run(false);
  h.elements['f-max'].value='40';h.elements['f-terms'].value='a,b,c,d,e';await h.app.run(false);
  assert.equal(calls,0);
});
test('session restore preserves report date and complete rows',async()=>{
  const storage=new Map();const h=harness(async url=>url.includes('health')?health():api([sample()]),storage);
  await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);
  const second=harness(async()=>health(),storage);await second.ready();
  assert.equal(second.app.state.rows.length,1);assert.equal(second.app.state.reportDate,h.app.state.reportDate);
});
test('preview escapes untrusted values and CSV neutralizes formula cells',async()=>{
  const row=sample();row['集团']='<img src=x onerror=alert(1)>';row['公开电话']='+1 555 123';row['建议核查']='=HYPERLINK("bad")';
  const h=harness(async url=>url.includes('health')?health():api([row]));await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);
  assert.equal(h.elements.preview.innerHTML.includes('<img'),false);
  const csv=h.app.csvText();assert.ok(csv.startsWith('\uFEFF'));assert.ok(csv.includes("'+1 555 123"));assert.ok(csv.includes("'=HYPERLINK"));
  assert.equal(h.context.ReportFiles.FIELDS.length,28);
});
test('health failure blocks execution but restored files remain downloadable',async()=>{
  let calls=0;const h=harness(async()=>{calls++;throw new Error('offline');});await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);
  assert.equal(calls,1);assert.equal(h.elements.start.disabled,true);
});
test('worksheet shows every record and all 28 Excel columns without truncation',async()=>{
  const rows=Array.from({length:37},(_,i)=>Object.assign(sample('P0','项目 '+i),{'公开事实与限制':'完整事实 '+i+'\n第二行','公开邮箱':'contact'+i+'@example.com','事实5':'https://example.com/unique/'+i}));
  const h=harness(async url=>url.includes('health')?health():api(rows));await h.ready();h.elements['f-token'].value='secret';
  await h.app.run(false);
  const html=h.elements.preview.innerHTML;
  assert.equal((html.match(/<tr>/g)||[]).length,38);
  assert.equal((html.match(/<td(?: |>|\n)/g)||[]).length,37*29);
  assert.equal((html.match(/scope="col"/g)||[]).length,29);
  assert.ok(html.includes('contact36@example.com'));assert.ok(html.includes('https://example.com/unique/36'));
  assert.ok(html.includes('完整事实 36\n第二行'));assert.ok(html.includes('>AB</span>补充核验链接'));
  const labels=Array.from(html.matchAll(/<span class="column-letter" aria-hidden="true">[A-Z]+<\/span>([^<]+)<\/th>/g),m=>m[1]);
  assert.deepEqual(labels,Array.from(h.context.ReportFiles.FIELDS));
});
test('search includes hidden-to-the-right fields; filters never change full Excel export',async()=>{
  const a=sample('P0','第一项目'),b=sample('P1','第二项目'),c=sample('P1','第三项目');
  b['事实5']='https://example.com/evidence-only-match';b['状态']='存量';c['状态']='存量';
  const h=harness(async url=>url.includes('health')?health():api([a,b,c]));await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);
  const csvBefore=h.app.csvText();
  h.elements['table-search'].value='evidence-only-match';h.elements['table-search'].events.input();
  assert.equal(h.app.visibleRows().length,1);assert.equal(h.app.visibleRows()[0]['美国主体或项目'],'第二项目');
  assert.equal(h.elements['visible-count'].textContent,'显示 1 / 3 条');
  h.elements['table-reset'].events.click();
  h.elements['table-tier'].value='P1';h.elements['table-tier'].events.change();
  h.elements['table-status'].value='存量';h.elements['table-status'].events.change();
  assert.equal(h.app.visibleRows().length,2);assert.equal(h.app.csvText(),csvBefore);assert.equal(h.app.state.rows.length,3);
  h.elements['table-search'].value='no-match';h.elements['table-search'].events.input();assert.ok(h.elements.preview.innerHTML.includes('没有匹配'));
  h.elements['table-reset'].events.click();assert.equal(h.app.visibleRows().length,3);assert.equal(h.elements['table-reset'].hidden,true);
});
test('offline historical preview works without API calls and can export the shown rows',async()=>{
  let calls=0;const preview={rows:[sample()],config:{tiers:['P0']},done:[{batch:'P0',rows:1}],reportDate:'2026-12-17',complete:true};
  const h=harness(async()=>{calls++;throw new Error('No network in offline preview');},new Map(),preview);await h.ready();
  assert.equal(calls,0);assert.equal(h.elements['dl-xlsx'].disabled,false);assert.equal(h.app.state.rows.length,1);
  assert.ok(h.elements['report-meta'].textContent.includes('历史数据预览'));
  assert.ok(h.context.ReportFiles.file('xlsx',h.app.state.rows,h.app.state).data.length>0);
  await h.app.run(false);assert.equal(calls,0);
});
function zipFiles(value){
  const data=value instanceof Uint8Array?value:new Uint8Array(value),view=new DataView(data.buffer,data.byteOffset,data.byteLength),out=new Map();let at=0;
  while(at+30<=data.length&&view.getUint32(at,true)===0x04034b50){
    assert.equal(view.getUint16(at+8,true),0);const size=view.getUint32(at+18,true),nameLength=view.getUint16(at+26,true),extra=view.getUint16(at+28,true);
    const start=at+30+nameLength+extra,name=new TextDecoder().decode(data.slice(at+30,at+30+nameLength));out.set(name,data.slice(start,start+size));at=start+size;
  }return out;
}
test('selected Beijing cutoff and edited Skill reach every request and frozen export',async()=>{
  const calls=[],h=harness(async(url,opts)=>url.includes('health')?health():(calls.push(JSON.parse(opts.body)),api([sample()])));
  await h.ready();h.elements['f-token'].value='secret';h.elements['f-date'].value='2026-12-01';h.elements['f-time'].value='18:30';h.elements['f-timezone'].value='Asia/Shanghai';
  const skill='只关注扩建项目，按公开证据判断。';h.elements['f-skill'].value=skill;await h.app.run(false);
  assert.equal(calls.length,3);assert.ok(calls.every(c=>c.cutoff==='2026-12-01T10:30:00.000Z'&&c.skillInstructions===skill));
  assert.equal(h.app.state.reportDate,'2026-12-01');assert.equal(h.app.state.reportTime,'18:30');assert.ok(h.app.state.cutoff.includes('UTC+08:00'));
  h.elements['f-skill'].value='下一轮不同说明';
  const file=h.context.ReportFiles.file('xlsx',h.app.state.rows,h.app.state);assert.ok(file.name.includes('20261201_1830'));
  const xlsx=zipFiles(file.data);assert.ok(new TextDecoder().decode(xlsx.get('xl/workbook.xml')).includes('运行说明'));
  const notes=new TextDecoder().decode(xlsx.get('xl/worksheets/sheet2.xml'));assert.ok(notes.includes(skill));assert.ok(notes.includes('2026-12-01 18:30 UTC+08:00'));
  const archive=zipFiles(h.context.ReportFiles.file('zip',h.app.state.rows,h.app.state).data);
  assert.equal(new TextDecoder().decode(archive.get('SKILL.md')),skill);
});
test('Skill draft persists locally and can be restored to default',async()=>{
  const drafts=new Map(),h=harness(async()=>health(),new Map(),null,drafts);await h.ready();
  h.elements['f-skill'].value='自定义说明';h.elements['save-skill'].events.click();
  const next=harness(async()=>health(),new Map(),null,drafts);await next.ready();assert.equal(next.elements['f-skill'].value,'自定义说明');
  next.elements['reset-skill'].events.click();assert.equal(next.elements['f-skill'].value,next.context.SKILL_MD);assert.equal(drafts.size,0);
});
test('nonexistent and future cutoff dates cannot start a run',async()=>{
  let calls=0;const h=harness(async url=>url.includes('health')?health():(calls++,api()));await h.ready();h.elements['f-token'].value='secret';
  h.elements['f-date'].value='2026-02-30';h.elements['f-time'].value='12:00';await h.app.run(false);
  h.elements['f-date'].value='2099-01-01';await h.app.run(false);assert.equal(calls,0);
});
test('background completion polls the existing task instead of submitting a second create',async()=>{
  const calls=[],h=harness(async(url,opts)=>{
    if(url.includes('health'))return health();const body=JSON.parse(opts.body);calls.push(body);
    return body.responseId?api([sample()]):Response.json({ok:true,pending:true,responseId:'resp_background_1',retryAfterMs:1000});
  });await h.ready();h.elements['f-token'].value='secret';h.checks[1].checked=false;h.checks[2].checked=false;
  await h.app.run(false);assert.equal(calls.length,2);assert.equal(calls[0].responseId,undefined);assert.equal(calls[1].responseId,'resp_background_1');assert.equal(h.app.state.complete,true);assert.deepEqual(Object.keys(h.app.state.jobs),[]);
});
test('refresh and resume restore the saved background task ID',async()=>{
  const storage=new Map(),config={tiers:['P0'],states:[],extraTerms:[],maxRows:40,cutoff:'2026-12-01T00:00:00.000Z',reportDate:'2026-12-01',reportTime:'00:00',cutoffZone:'UTC',skillInstructions:'旧任务说明'};
  storage.set('us-simple-openai-v3',JSON.stringify({rows:[],done:[],logs:[],warns:[],coverage:[],running:true,config,jobs:{P0:'resp_saved_1'}}));
  const calls=[],h=harness(async(url,opts)=>url.includes('health')?health():(calls.push(JSON.parse(opts.body)),api([sample()])),storage);await h.ready();h.elements['f-token'].value='secret';await h.app.run(true);
  assert.equal(calls.length,1);assert.equal(calls[0].responseId,'resp_saved_1');assert.equal(calls[0].skillInstructions,'旧任务说明');assert.equal(h.app.state.complete,true);
});
test('stop sends cancellation for a saved OpenAI task',async()=>{
  const calls=[],h=harness(async(url,opts)=>{
    if(url.includes('health'))return health();const body=JSON.parse(opts.body);calls.push(body);
    return body.action==='cancel'?Response.json({ok:true,cancelled:true}):Response.json({ok:true,pending:true,responseId:'resp_stop_'+body.batch,retryAfterMs:1000});
  });await h.ready();h.elements['f-token'].value='secret';const running=h.app.run(false);await h.ready();
  await h.elements.stop.events.click();await running;
  assert.equal(calls.filter(c=>c.action==='cancel').length,2);assert.equal(h.app.state.running,false);assert.equal(h.app.state.cancelling,false);assert.deepEqual(Object.keys(h.app.state.jobs),[]);
});
test('failed run keeps the specific cause visible and restores it without another API call',async()=>{
  const storage=new Map(),message='OpenAI HTTP 400：参数 text.format 不受支持';
  const h=harness(async url=>url.includes('health')?health():Response.json({error:message},{status:502}),storage);await h.ready();h.elements['f-token'].value='secret';await h.app.run(false);
  assert.ok(h.elements.status.textContent.includes(message));assert.equal(h.elements.status.className,'status err');assert.equal(h.elements['run-details'].open,true);
  let calls=0;const restored=harness(async url=>{if(!url.includes('health'))calls++;return health();},storage);await restored.ready();
  assert.ok(restored.elements.status.textContent.includes(message));assert.equal(calls,0);
  let copied='';restored.context.navigator={clipboard:{writeText:async text=>{copied=text;}}};
  await restored.elements['copy-error'].events.click();assert.equal(copied,restored.elements.status.textContent);assert.equal(restored.elements['copy-error'].textContent,'已复制');
});
