/* Private SQLite-backed Durable Object. Only the authenticated Worker calls it. */
const TIERS=['P0','P1','P2'],DAY=86400000;
const ID=/^[a-f0-9-]{36}$/;
function fail(message,status=400){return Object.assign(new Error(message),{httpStatus:status});}
function validDay(day){return typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day+'T00:00:00Z'))&&new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day;}
export class TaskStore {
  constructor(ctx,env,helpers){
    this.ctx=ctx;this.env=env;this.h=helpers;this.sql=ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, report_date TEXT NOT NULL, status TEXT NOT NULL, row_count INTEGER NOT NULL DEFAULT 0, tiers TEXT NOT NULL, deleted_at INTEGER, delete_batch TEXT)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS tasks_dates ON tasks(deleted_at,report_date,created_at)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS chunks (entity TEXT NOT NULL, n INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(entity,n))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS batches (task_id TEXT NOT NULL, tier TEXT NOT NULL, status TEXT NOT NULL, response_id TEXT, lease_until INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(task_id,tier))');
  }
  rows(query,...args){return this.sql.exec(query,...args).toArray();}
  transaction(fn){return this.ctx.storage.transactionSync(fn);}
  write(entity,value){
    const text=JSON.stringify(value);if(new TextEncoder().encode(text).length>6000000)throw fail('任务数据超过 6 MB，请减少单次记录数。',413);
    this.sql.exec('DELETE FROM chunks WHERE entity=?',entity);
    for(let i=0;i<text.length;i+=64000)this.sql.exec('INSERT INTO chunks(entity,n,value) VALUES(?,?,?)',entity,i/64000,text.slice(i,i+64000));
  }
  read(entity){const rows=this.rows('SELECT value FROM chunks WHERE entity=? ORDER BY n',entity);return rows.length?JSON.parse(rows.map(r=>r.value).join('')):null;}
  meta(id){if(!ID.test(id||''))throw fail('任务编号不合法。');const row=this.rows('SELECT * FROM tasks WHERE id=? AND deleted_at IS NULL',id)[0];if(!row)throw fail('任务不存在或已删除。',404);return row;}
  snapshot(id){this.meta(id);const s=this.read(id);if(!s)throw fail('任务数据不存在。',404);return s;}
  busy(id){return !!this.rows("SELECT tier FROM batches WHERE task_id=? AND lease_until>? AND status IN ('submitting','polling') LIMIT 1",id,Date.now()).length;}
  save(s){
    const now=new Date().toISOString();
    s.taskId=s.taskId||s.id;
    s.progress=s.progress||{};s.readyJobs=s.readyJobs||{};
    s.stopPending=!!s.stop&&(this.busy(s.taskId)||Object.keys(s.jobs||{}).length>0);
    const status=s.complete?'completed':s.stop?'stopped':this.busy(s.taskId)||Object.keys(s.jobs||{}).length?'running':s.lastError?'failed':'pending';
    s.running=status==='running';s.cancelling=false;
    this.transaction(()=>{this.write(s.taskId,s);this.sql.exec('UPDATE tasks SET updated_at=?,status=?,row_count=? WHERE id=? AND deleted_at IS NULL',now,status,s.rows.length,s.taskId);});
    return s;
  }
  create(body){
    const c=body.config;
    if(!c||!Array.isArray(c.tiers)||!c.tiers.length||c.tiers.some(t=>!TIERS.includes(t))||new Set(c.tiers).size!==c.tiers.length)throw fail('请选择有效行业。');
    if(!validDay(c.reportDate)||!Number.isFinite(Date.parse(c.cutoff))||Date.parse(c.cutoff)>Date.now()+60000)throw fail('报表日期或截止时间无效。');
    if(typeof c.skillInstructions!=='string'||!c.skillInstructions.trim()||c.skillInstructions.length>30000)throw fail('Skill 说明无效。');
    if(!Number.isInteger(c.maxRows)||c.maxRows<1||c.maxRows>100||!Array.isArray(c.states)||!Array.isArray(c.extraTerms))throw fail('任务范围无效。');
    const config=Object.fromEntries(['tiers','states','extraTerms','maxRows','concurrency','skillInstructions','cutoff','timezone','cutoffZone','reportDate','reportTime','cutoffDisplay'].filter(k=>c[k]!==undefined).map(k=>[k,c[k]]));
    const id=crypto.randomUUID(),now=new Date().toISOString();
    const s={taskId:id,config,rows:[],done:[],logs:[],warns:[],coverage:[],jobs:{},readyJobs:{},progress:{},running:false,stop:false,complete:false,lastError:'',startedAt:now,finishedAt:'',reportDate:c.reportDate,reportTime:c.reportTime||'',cutoff:c.cutoffDisplay||c.cutoff,skillInstructions:c.skillInstructions,states:c.states.join('、')||'美国 50 州及 DC'};
    this.transaction(()=>{this.sql.exec('INSERT INTO tasks(id,created_at,updated_at,report_date,status,tiers) VALUES(?,?,?,?,?,?)',id,now,now,c.reportDate,'pending',c.tiers.join('、'));this.write(id,s);});
    return s;
  }
  cleanup(){
    const expired=this.rows('SELECT id FROM tasks WHERE deleted_at IS NOT NULL AND deleted_at<?',Date.now()-7*DAY);
    this.transaction(()=>{for(const {id}of expired){this.sql.exec('DELETE FROM chunks WHERE entity=? OR entity LIKE ?',id,'result:'+id+':%');this.sql.exec('DELETE FROM batches WHERE task_id=?',id);this.sql.exec('DELETE FROM tasks WHERE id=?',id);}});
  }
  filter(body){
    const from=body.from||'',to=body.to||'';
    if(from&&!validDay(from)||to&&!validDay(to)||from&&to&&from>to)throw fail('日期范围无效。');
    return {where:'deleted_at IS NULL'+(from?' AND report_date>=?':'')+(to?' AND report_date<=?':''),args:[...(from?[from]:[]),...(to?[to]:[])]};
  }
  list(url){
    this.cleanup();const f=this.filter(Object.fromEntries(url.searchParams));
    const page=Math.max(0,Math.min(100000,Math.floor(Number(url.searchParams.get('page'))||0))),size=10;
    const tasks=this.rows("SELECT id,created_at,updated_at,report_date,status,row_count,tiers,(SELECT COUNT(*) FROM batches b WHERE b.task_id=tasks.id AND b.status='completed') AS completed_count FROM tasks WHERE "+f.where+' ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?',...f.args,size,page*size);
    tasks.forEach(t=>{if(t.status==='running'&&Date.now()-Date.parse(t.updated_at)>90000)t.status='pending';});
    return {ok:true,tasks,total:this.rows('SELECT COUNT(*) AS n FROM tasks WHERE '+f.where,...f.args)[0].n,page,pageSize:size,canUndo:!!this.rows('SELECT id FROM tasks WHERE deleted_at IS NOT NULL LIMIT 1').length};
  }
  async remove(body){
    let tasks;
    if(body.ids){if(!Array.isArray(body.ids)||!body.ids.length||body.ids.length>100||body.ids.some(id=>!ID.test(id)))throw fail('删除任务编号无效。');tasks=body.ids.map(id=>this.meta(id));}
    else{if(!body.from&&!body.to)throw fail('请先选择要删除的报表日期。');const f=this.filter(body);tasks=this.rows('SELECT * FROM tasks WHERE '+f.where,...f.args);}
    // Stopped tasks may retain IDs for responses that have already finished.
    // Reconcile them before applying the active-task deletion guard.
    await Promise.all(tasks.filter(t=>!this.busy(t.id)).map(async t=>{const s=this.snapshot(t.id);if(s.stop)await Promise.allSettled(Object.entries(s.jobs||{}).map(([tier,id])=>this.cancelOne(t.id,tier,id)));}));
    const now=Date.now(),batch=crypto.randomUUID();let deleted=0,blocked=0;
    this.transaction(()=>{for(const t of tasks){const s=this.snapshot(t.id);if(this.busy(t.id)||Object.keys(s.jobs||{}).length){blocked++;continue;}this.sql.exec('UPDATE tasks SET deleted_at=?,delete_batch=? WHERE id=?',now,batch,t.id);deleted++;}});
    return {ok:true,deleted,blocked};
  }
  undo(){
    this.cleanup();const last=this.rows('SELECT delete_batch FROM tasks WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 1')[0];
    if(!last)return {ok:true,restored:0};const n=this.rows('SELECT COUNT(*) AS n FROM tasks WHERE delete_batch=? AND deleted_at IS NOT NULL',last.delete_batch)[0].n;
    this.sql.exec('UPDATE tasks SET deleted_at=NULL,delete_batch=NULL WHERE delete_batch=?',last.delete_batch);return {ok:true,restored:n};
  }
  resume(id){const s=this.snapshot(id);s.stop=false;s.lastError='';s.finishedAt='';return this.save(s);}
  async provider(config,tier,responseId,action){
    const request=new Request('https://tasks.internal/api/screen',{method:'POST',headers:{'Content-Type':'application/json','x-screen-token':this.env.SCREEN_TOKEN},body:JSON.stringify({...config,batch:tier,...(responseId?{responseId}:{}),...(action?{action}:{})})});
    try{return await this.h.screen(request,this.env);}catch(e){return this.h.failure(e,this.env);}
  }
  async cancelOne(id,tier,responseId){
    const s=this.snapshot(id),res=await this.provider(s.config,tier,responseId,'cancel'),data=await res.json();
    const latest=this.snapshot(id);
    latest.progress=latest.progress||{};latest.readyJobs=latest.readyJobs||{};
    if(res.ok&&(data.cancelled||['completed','failed','incomplete','cancelled'].includes(data.status))&&latest.jobs[tier]===responseId){
      delete latest.jobs[tier];
      const ready=data.status==='completed';
      if(ready)latest.readyJobs[tier]=responseId;else delete latest.readyJobs[tier];
      latest.progress[tier]=ready?'ready':'stopped';
      this.sql.exec('UPDATE batches SET status=?,response_id=?,lease_until=0 WHERE task_id=? AND tier=? AND response_id=?',ready?'ready':'cancelled',ready?responseId:null,id,tier,responseId);
    }
    else if(!res.ok&&data.restartRequired&&latest.jobs[tier]===responseId){delete latest.jobs[tier];delete latest.readyJobs[tier];latest.progress[tier]='stopped';this.sql.exec("UPDATE batches SET status='failed',response_id=NULL,lease_until=0 WHERE task_id=? AND tier=? AND response_id=?",id,tier,responseId);}
    else if(!res.ok)latest.warns.push('['+tier+'] 未确认后台取消：'+(data.error||'接口错误'));
    this.save(latest);return !latest.jobs[tier];
  }
  async stop(id){
    const s=this.snapshot(id);s.stop=true;s.running=false;s.finishedAt=new Date().toISOString();this.save(s);
    await Promise.allSettled(Object.entries(s.jobs||{}).map(([tier,responseId])=>this.cancelOne(id,tier,responseId)));
    const latest=this.snapshot(id);latest.stop=true;latest.running=false;return this.save(latest);
  }
  async screen(body){
    const id=body.taskId,s=this.snapshot(id),tier=body.batch;
    if(!s.config.tiers.includes(tier))throw fail('该行业不属于本次任务。');
    if(body.action==='cancel')return this.h.json({ok:true,cancelled:await this.cancelOne(id,tier,s.jobs[tier]||body.responseId)});
    if(s.stop)return this.h.json({error:'任务已停止，请点击继续未完成批次后再执行。',taskStopped:true},409);
    const prior=this.rows('SELECT * FROM batches WHERE task_id=? AND tier=?',id,tier)[0];
    if(prior?.status==='completed'){const cached=this.read('result:'+id+':'+tier);if(cached)return this.h.json(cached);}
    if(prior&&prior.lease_until>Date.now())return this.h.json({ok:true,pending:true,taskPending:true,responseId:prior.response_id||undefined,retryAfterMs:2500},202);
    if(prior?.status==='unknown'||prior?.status==='submitting'&&!prior.response_id){
      s.lastError='['+tier+'] 上次创建请求未取得任务编号，无法确认 OpenAI 是否仍在执行。请先核对 OpenAI 后台记录，再新建任务。';
      this.sql.exec("UPDATE batches SET status='unknown',lease_until=0 WHERE task_id=? AND tier=?",id,tier);this.save(s);
      return this.h.json({error:s.lastError},409);
    }
    const responseId=prior?.response_id||s.jobs[tier]||s.readyJobs?.[tier];
    this.sql.exec('INSERT INTO batches(task_id,tier,status,response_id,lease_until) VALUES(?,?,?,?,?) ON CONFLICT(task_id,tier) DO UPDATE SET status=excluded.status,response_id=excluded.response_id,lease_until=excluded.lease_until',id,tier,responseId?'polling':'submitting',responseId||null,Date.now()+90000);
    s.progress=s.progress||{};s.progress[tier]=responseId?'processing':'submitting';
    this.save(s);
    const res=await this.provider(s.config,tier,responseId),data=await res.json();
    const current=this.snapshot(id);
    current.progress=current.progress||{};current.readyJobs=current.readyJobs||{};
    if(res.ok&&data.pending){
      current.jobs[tier]=data.responseId;
      delete current.readyJobs[tier];current.progress[tier]=data.status==='queued'?'queued':'processing';
      this.sql.exec("UPDATE batches SET status='pending',response_id=?,lease_until=0 WHERE task_id=? AND tier=?",data.responseId,id,tier);this.save(current);
      if(current.stop){await this.cancelOne(id,tier,data.responseId);return this.h.json({error:'任务已停止。',taskStopped:true},409);}
      return this.h.json(data,res.status);
    }
    if(res.ok){
      this.sql.exec("UPDATE batches SET status='completed',response_id=NULL,lease_until=0 WHERE task_id=? AND tier=?",id,tier);delete current.jobs[tier];
      delete current.readyJobs[tier];current.progress[tier]='completed';
      const tiers=current.config.tiers,identity=r=>JSON.stringify(['集团','美国主体或项目','位置或范围'].map(k=>String(r[k]||'').trim().toLowerCase()));
      const rows=new Map(current.rows.map(r=>[identity(r),r]));
      for(const r of data.rows){const key=identity(r),old=rows.get(key);if(!old||tiers.indexOf(r['层级'])<tiers.indexOf(old['层级']))rows.set(key,r);}
      current.rows=Array.from(rows.values()).sort((a,b)=>tiers.indexOf(a['层级'])-tiers.indexOf(b['层级']));
      current.done=current.done.filter(d=>d.batch!==tier);current.done.push({batch:tier,rows:data.rows.length});
      current.coverage=current.coverage.filter(c=>c.batch!==tier);current.coverage.push({...data.coverage,batch:tier,model:data.config?.model,responseId:data.config?.responseId,usage:data.usage||null});
      current.logs.push('['+tier+'] '+new Date().toISOString()+' · '+data.rows.length+' 行，云端已保存');
      current.warns.push(...(data.warnings||[]).map(w=>'['+tier+'] '+w));
      current.complete=tiers.every(t=>current.done.some(d=>d.batch===t&&!d.error));
      if(current.complete){current.lastError='';current.finishedAt=new Date().toISOString();}
      this.transaction(()=>this.write('result:'+id+':'+tier,data));this.save(current);
      return this.h.json(data);
    }
    const unknown=!responseId&&res.status===502&&!data.restartRequired&&(!data.diagnostics||!data.diagnostics.upstreamStatus);
    this.sql.exec('UPDATE batches SET status=?,response_id=?,lease_until=0 WHERE task_id=? AND tier=?',unknown?'unknown':'failed',data.restartRequired?null:responseId||null,id,tier);
    if(data.restartRequired){delete current.jobs[tier];delete current.readyJobs[tier];}
    current.progress[tier]='failed';
    current.done=current.done.filter(d=>d.batch!==tier);current.done.push({batch:tier,rows:0,error:true});
    current.lastError='['+tier+'] '+(data.error||'生成失败');current.warns.push(current.lastError);current.finishedAt=new Date().toISOString();this.save(current);
    return this.h.json(data,res.status);
  }
  async fetch(request){
    try{
      const url=new URL(request.url),parts=url.pathname.split('/').filter(Boolean);
      if(request.method==='GET'&&parts.length===1)return this.h.json(this.list(url));
      if(request.method==='GET'&&parts[1]==='latest'){
        const latest=this.rows("SELECT id FROM tasks WHERE deleted_at IS NULL ORDER BY (row_count>0 OR status='completed') DESC,created_at DESC,rowid DESC LIMIT 1")[0];
        return this.h.json({ok:true,snapshot:latest?{...this.snapshot(latest.id),running:false,cancelling:false}:null});
      }
      if(request.method==='GET'&&parts.length===2)return this.h.json({ok:true,snapshot:{...this.snapshot(parts[1]),running:false,cancelling:false}});
      let body;try{body=JSON.parse(await this.h.readBody(request,6500000));}catch(e){if(e.httpStatus)throw e;throw fail('请求体不是合法 JSON。');}
      if(!body||typeof body!=='object'||Array.isArray(body))throw fail('请求内容无效。');
      if(parts[0]==='screen')return await this.screen(body);
      if(request.method==='POST'&&parts.length===1)return this.h.json({ok:true,snapshot:this.create(body)},201);
      if(request.method==='POST'&&parts[1]==='delete')return this.h.json(await this.remove(body));
      if(request.method==='POST'&&parts[1]==='undo')return this.h.json(this.undo());
      if(request.method==='POST'&&parts[2]==='stop')return this.h.json({ok:true,snapshot:await this.stop(parts[1])});
      if(request.method==='POST'&&parts[2]==='resume')return this.h.json({ok:true,snapshot:this.resume(parts[1])});
      throw fail('未找到任务操作。',404);
    }catch(e){return this.h.failure(e,this.env);}
  }
}
