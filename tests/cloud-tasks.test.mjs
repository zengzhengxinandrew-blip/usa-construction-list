import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker,{ReportTaskStore} from '../_worker.js';
const fields=JSON.parse(readFileSync(new URL('../data/spec.json',import.meta.url))).fields.map(f=>f.n);
const cfg={tiers:['P0'],states:[],extraTerms:[],maxRows:40,concurrency:2,skillInstructions:'公开事实核验。',cutoff:'2026-12-01T10:30:00.000Z',timezone:'UTC',cutoffZone:'Asia/Shanghai',reportDate:'2026-12-01',reportTime:'18:30',cutoffDisplay:'2026-12-01 18:30 UTC+08:00'};
function row(tier='P0',name='Factory'){return Object.assign(Object.fromEntries(fields.map(k=>[k,''])),{'层级':tier,'状态':'优先核查','集团':'Group','美国主体或项目':name,'位置或范围':'TX','公开事实与限制':'建设状态待核','事实1':'https://example.com/factory'});}
function output(body,rows){
  const tier=body.text.format.schema.properties.rows.items.properties['层级'].enum[0];
  return {id:'resp_cloud_'+tier,status:'completed',metadata:body.metadata,model:'test',output:[{type:'web_search_call',status:'completed',action:{type:'search',queries:['actual search'],sources:[{url:'https://example.com/factory'}]}},{type:'message',content:[{type:'output_text',text:JSON.stringify({rows:rows||[row(tier)],coverage:{queries:[],notes:'',limits:'待核'}})}]}]};
}
function setup(){
  const db=new DatabaseSync(':memory:');
  const ctx={storage:{sql:{exec(sql,...args){const stmt=db.prepare(sql);const rows=stmt.columns().length?stmt.all(...args):(stmt.run(...args),[]);return {toArray:()=>rows};}},transactionSync(fn){db.exec('BEGIN');try{const v=fn();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}}}};
  const env={SCREEN_TOKEN:'secret',OPENAI_API_KEY:'api-test',OPENAI_MODEL:'test'},store=new ReportTaskStore(ctx,env);
  env.TASK_HISTORY={idFromName:n=>n,get:()=>({fetch:r=>store.fetch(r)})};
  const call=async(path='',body,token='secret')=>worker.fetch(new Request('https://test.invalid/api/'+(path.startsWith('screen')?path:'tasks'+path),{method:body?'POST':'GET',headers:{'x-screen-token':token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),env);
  const create=async(config=cfg)=>(await(await call('',{config})).json()).snapshot;
  return {db,env,store,call,create};
}
async function upstream(fn,handler){const original=globalThis.fetch,calls=[];globalThis.fetch=async(url,opts)=>{assert.ok(String(url).startsWith('https://api.openai.com/v1/responses'));const body=opts.body?JSON.parse(opts.body):null;calls.push({url:String(url),body});return handler?handler({url:String(url),body},calls):Response.json(output(body));};try{await fn(calls);}finally{globalThis.fetch=original;}}
test('cloud task history requires password for list, read, create, delete and undo',async()=>{
  const h=setup();for(const [path,body]of [['',null],['/latest',null],['',{config:cfg}],['/delete',{from:'2026-12-01'}],['/undo',{}]])assert.equal((await h.call(path,body,'wrong')).status,401);
  assert.equal((await(await worker.fetch(new Request('https://test.invalid/api/health'),h.env)).json()).cloudHistory,true);
});
test('server creates cloud record and a different client can retrieve its frozen configuration',async()=>{
  const h=setup(),s=await h.create();assert.ok(s.taskId);const data=await(await h.call('/'+s.taskId)).json();assert.equal(data.snapshot.config.skillInstructions,cfg.skillInstructions);assert.equal(data.snapshot.reportDate,'2026-12-01');
  assert.equal(JSON.stringify(data).includes('api-test'),false);assert.equal(JSON.stringify(data).includes('secret'),false);
});
test('completed server result remains downloadable and becomes the default latest report',async()=>upstream(async calls=>{
  const h=setup(),s=await h.create();const response=await h.call('screen',{taskId:s.taskId,batch:'P0'});assert.equal(response.status,200);assert.equal(calls.length,1);
  const latest=(await(await h.call('/latest')).json()).snapshot;assert.equal(latest.taskId,s.taskId);assert.equal(latest.rows.length,1);assert.equal(latest.complete,true);assert.equal(latest.running,false);
  const pending=await h.create();assert.notEqual(pending.taskId,s.taskId);assert.equal((await(await h.call('/latest')).json()).snapshot.taskId,s.taskId);
}));
test('completed batch requests are cached across clients and never create another OpenAI call',async()=>upstream(async calls=>{
  const h=setup(),s=await h.create();await h.call('screen',{taskId:s.taskId,batch:'P0'});const again=await(await h.call('screen',{taskId:s.taskId,batch:'P0'})).json();assert.equal(again.rows.length,1);assert.equal(calls.length,1);
}));
test('simultaneous clients cannot submit the same industry twice',async()=>{
  let resolve,started;const ready=new Promise(r=>{started=r;});
  await upstream(async calls=>{
    const h=setup(),s=await h.create(),first=h.call('screen',{taskId:s.taskId,batch:'P0'});
    await ready;const other=await h.call('screen',{taskId:s.taskId,batch:'P0'});const queued=await other.json();assert.equal(other.status,202);assert.equal(queued.taskPending,true);assert.equal(calls.length,1);
    resolve();assert.equal((await first).status,200);
  },({body})=>new Promise(r=>{resolve=()=>r(Response.json(output(body)));started();}));
});
test('a crashed submission with expired lease cannot silently create a duplicate task',async()=>upstream(async calls=>{
  const h=setup(),s=await h.create();h.db.prepare('INSERT INTO batches(task_id,tier,status,response_id,lease_until) VALUES(?,?,?,?,?)').run(s.taskId,'P0','submitting',null,Date.now()-1000);
  const response=await h.call('screen',{taskId:s.taskId,batch:'P0'});assert.equal(response.status,409);assert.equal(calls.length,0);assert.ok((await response.json()).error.includes('无法确认'));
}));
test('server saves pending provider ID before browser acknowledgement and resumes it after refresh',async()=>{
  let metadata;
  await upstream(async calls=>{
    const h=setup(),s=await h.create();await h.call('screen',{taskId:s.taskId,batch:'P0'});
    const saved=(await(await h.call('/'+s.taskId)).json()).snapshot;assert.equal(saved.jobs.P0,'resp_saved_cloud');
    await h.call('screen',{taskId:s.taskId,batch:'P0'});assert.equal(calls.length,2);assert.ok(calls[1].url.includes('resp_saved_cloud'));assert.equal(calls[1].body,null);
  },({body})=>{if(body){metadata=body.metadata;return Response.json({id:'resp_saved_cloud',status:'queued',metadata});}return Response.json(output({metadata,text:{format:{schema:{properties:{rows:{items:{properties:{'层级':{enum:['P0']}}}}}}}}}));});
});
test('stop cancels known provider jobs and blocks later queued industries',async()=>{
  let metadata;
  await upstream(async calls=>{
    const h=setup(),s=await h.create({...cfg,tiers:['P0','P1']});await h.call('screen',{taskId:s.taskId,batch:'P0'});
    const stopped=(await(await h.call('/'+s.taskId+'/stop',{})).json()).snapshot;assert.equal(stopped.stop,true);assert.deepEqual(stopped.jobs,{});
    const after=await h.call('screen',{taskId:s.taskId,batch:'P1'});assert.equal(after.status,409);assert.equal((await after.json()).taskStopped,true);assert.equal(calls.filter(c=>c.body?.background).length,1);
  },({url,body})=>{if(body?.metadata)metadata=body.metadata;return Response.json({id:'resp_stop_cloud',status:url.endsWith('/cancel')?'cancelled':'queued',metadata});});
});
test('stop during initial submission cancels the ID when that request eventually returns',async()=>{
  let release,metadata,started;const ready=new Promise(r=>{started=r;});
  await upstream(async()=>{
    const h=setup(),s=await h.create(),running=h.call('screen',{taskId:s.taskId,batch:'P0'});await ready;
    await h.call('/'+s.taskId+'/stop',{});release();assert.equal((await running).status,409);
    const saved=(await(await h.call('/'+s.taskId)).json()).snapshot;assert.deepEqual(saved.jobs,{});assert.equal(saved.stop,true);
  },({url,body})=>{if(body?.background){metadata=body.metadata;return new Promise(r=>{release=()=>r(Response.json({id:'resp_late_cloud',status:'queued',metadata}));started();});}return Response.json({id:'resp_late_cloud',status:url.endsWith('/cancel')?'cancelled':'queued',metadata});});
});
test('date filtering, soft delete and undo preserve tasks outside the selected report dates',async()=>{
  const h=setup(),a=await h.create(),b=await h.create({...cfg,reportDate:'2026-12-02'});
  const filtered=await(await h.call('?from=2026-12-01&to=2026-12-01')).json();assert.equal(filtered.total,1);assert.equal(filtered.tasks[0].id,a.taskId);
  const deleted=await(await h.call('/delete',{from:'2026-12-01',to:'2026-12-01'})).json();assert.equal(deleted.deleted,1);assert.equal((await h.call('/'+a.taskId)).status,404);assert.equal((await h.call('/'+b.taskId)).status,200);
  assert.equal((await(await h.call('/undo',{})).json()).restored,1);assert.equal((await h.call('/'+a.taskId)).status,200);
});
test('pending provider tasks are protected from deletion until cancelled or retrieved',async()=>upstream(async()=>{
  const h=setup(),s=await h.create();await h.call('screen',{taskId:s.taskId,batch:'P0'});const deleted=await(await h.call('/delete',{ids:[s.taskId]})).json();assert.equal(deleted.deleted,0);assert.equal(deleted.blocked,1);
},({body})=>Response.json({id:'resp_pending_delete',status:'queued',metadata:body.metadata})));
test('legacy stopped task with an already completed provider response can be deleted and restored',async()=>{
  let original;
  await upstream(async calls=>{
    const h=setup(),s=await h.create();await h.call('screen',{taskId:s.taskId,batch:'P0'});
    const stale=h.store.snapshot(s.taskId);stale.stop=true;h.store.save(stale);
    const removed=await(await h.call('/delete',{ids:[s.taskId]})).json();assert.equal(removed.deleted,1);assert.equal(removed.blocked,0);
    assert.equal(h.store.read(s.taskId).readyJobs.P0,'resp_finished_legacy');assert.equal((await h.call('/'+s.taskId)).status,404);
    await h.call('/undo',{});await h.call('/'+s.taskId+'/resume',{});const result=await(await h.call('screen',{taskId:s.taskId,batch:'P0'})).json();assert.equal(result.rows.length,1);
    assert.equal(calls.filter(c=>c.body?.background).length,1);
  },({body})=>{if(body?.metadata){original=body;return Response.json({id:'resp_finished_legacy',status:'queued',metadata:body.metadata});}return Response.json({...output(original),id:'resp_finished_legacy'});});
});
test('stop recognizes terminal incomplete and failed statuses without retaining an active-job blocker',async()=>{
  for(const terminal of ['incomplete','failed']){
    let metadata;
    await upstream(async()=>{
      const h=setup(),s=await h.create();await h.call('screen',{taskId:s.taskId,batch:'P0'});const stopped=(await(await h.call('/'+s.taskId+'/stop',{})).json()).snapshot;
      assert.deepEqual(stopped.jobs,{});assert.equal(stopped.stopPending,false);assert.equal((await(await h.call('/delete',{ids:[s.taskId]})).json()).deleted,1);
    },({body})=>{if(body?.metadata){metadata=body.metadata;return Response.json({id:'resp_terminal',status:'queued',metadata});}return Response.json({id:'resp_terminal',status:terminal,metadata});});
  }
});
test('unconfirmed cancellation retains delete protection and a truthful stopPending flag',async()=>{
  let metadata;
  await upstream(async()=>{
    const h=setup(),s=await h.create();await h.call('screen',{taskId:s.taskId,batch:'P0'});const stopped=(await(await h.call('/'+s.taskId+'/stop',{})).json()).snapshot;assert.equal(stopped.stopPending,true);
    const removed=await(await h.call('/delete',{ids:[s.taskId]})).json();assert.equal(removed.deleted,0);assert.equal(removed.blocked,1);
  },({body})=>{if(body?.metadata){metadata=body.metadata;return Response.json({id:'resp_unconfirmed',status:'queued',metadata});}return Response.json({error:{code:'temporary_error',message:'Try again later'}},{status:503});});
});
test('cloud snapshot and list expose completed industry counts for progress restoration',async()=>upstream(async()=>{
  const h=setup(),s=await h.create({...cfg,tiers:['P0','P1']});await h.call('screen',{taskId:s.taskId,batch:'P0'});
  const saved=(await(await h.call('/'+s.taskId)).json()).snapshot;assert.equal(saved.progress.P0,'completed');assert.equal(saved.complete,false);assert.equal(saved.done.filter(d=>!d.error).length,1);
  const list=await(await h.call('')).json();assert.equal(list.tasks[0].completed_count,1);
}));
test('expired deleted tasks are purged while recent deleted tasks remain recoverable',async()=>{
  const h=setup(),s=await h.create();await h.call('/delete',{ids:[s.taskId]});h.db.prepare('UPDATE tasks SET deleted_at=? WHERE id=?').run(Date.now()-8*86400000,s.taskId);await h.call('');assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n,0);assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM chunks').get().n,0);
});
test('invalid dates, unbounded delete and unselected industries never start provider work',async()=>upstream(async calls=>{
  const h=setup(),s=await h.create();for(const path of ['?from=2026-02-30','?from=2026-12-02&to=2026-12-01'])assert.equal((await h.call(path)).status,400);
  assert.equal((await h.call('/delete',{})).status,400);assert.equal((await h.call('screen',{taskId:s.taskId,batch:'P1'})).status,400);assert.equal(calls.length,0);
}));
test('large snapshots are chunked and reconstructed without truncating report cells',async()=>upstream(async()=>{
  const h=setup(),s=await h.create({...cfg,maxRows:100});await h.call('screen',{taskId:s.taskId,batch:'P0'});
  assert.ok(h.db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE entity=?').get(s.taskId).n>1);
  const restored=(await(await h.call('/'+s.taskId)).json()).snapshot;assert.equal(restored.rows.length,100);assert.equal(restored.rows[99]['公开事实与限制'],'中'.repeat(900));
},({body})=>{
  const rows=Array.from({length:100},(_,i)=>({...row('P0','Factory '+i),'公开事实与限制':'中'.repeat(900)}));
  return Response.json(output(body,rows));
}));
