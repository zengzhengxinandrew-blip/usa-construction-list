/* Confirm -> run selected batches -> export a saved report snapshot. */
(function () {
  'use strict';
  var R=window.ReportFiles, STORE='us-simple-openai-v3', TOKEN='us-simple-token';
  var $=function(s){return document.querySelector(s);};
  var $$=function(s){return Array.prototype.slice.call(document.querySelectorAll(s));};
  var state={running:false,stop:false,active:'',rows:[],done:[],logs:[],warns:[],coverage:[],config:null,complete:false};
  var controllers={}, activeTasks=[], backendReady=false;
  var cloudHistory=false,historyBusy=false,historyDeleting=false,historyPage=0,historyTotal=0,preparing=false;
  var loggedIn=false;
  var tableKey='', summaryKey='', searchRows=null, searchIndex=[];
  var previewData=window.REPORT_PREVIEW || null;
  var SKILL_STORE='us-skill-draft-v1';
  function setCurrentTime(){
    var now=new Date(),zone=$('#f-timezone').value||'local';
    var shifted=new Date(now.getTime()+(zone==='Asia/Shanghai'?480:zone==='UTC'?0:-now.getTimezoneOffset())*60000).toISOString();
    $('#f-date').value=shifted.slice(0,10);$('#f-time').value=shifted.slice(11,16);
  }
  function readCutoff(){
    var day=$('#f-date').value,time=$('#f-time').value,zone=$('#f-timezone').value||'local';
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!/^\d{2}:\d{2}$/.test(time))throw new Error('请填写有效的报表日期和时间。');
    if(!['local','Asia/Shanghai','UTC'].includes(zone))throw new Error('请选择有效时区。');
    var date=new Date(day+'T'+time+':00'+(zone==='Asia/Shanghai'?'+08:00':zone==='UTC'?'Z':''));
    if(!Number.isFinite(date.getTime()))throw new Error('日期或时间无效。');
    var minutes=zone==='Asia/Shanghai'?480:zone==='UTC'?0:-date.getTimezoneOffset();
    if(new Date(date.getTime()+minutes*60000).toISOString().slice(0,16)!==day+'T'+time)throw new Error('该日期或当地时间不存在，请重新选择。');
    if(date.getTime()>Date.now()+60000)throw new Error('资料截止时间不能晚于当前时间。');
    var offset='UTC'+(minutes>=0?'+':'-')+String(Math.floor(Math.abs(minutes)/60)).padStart(2,'0')+':'+String(Math.abs(minutes)%60).padStart(2,'0');
    return {cutoff:date.toISOString(),timezone:'UTC',cutoffZone:zone,reportDate:day,reportTime:time,cutoffDisplay:day+' '+time+' '+offset};
  }
  function initializeSkill(){
    var text=window.SKILL_MD||'';
    if(!previewData){try{var draft=localStorage.getItem(SKILL_STORE);if(draft!==null)text=draft;}catch(e){/* Optional local persistence. */}}
    $('#f-skill').value=text;
    $('#skill-state').textContent=text===(window.SKILL_MD||'')?'默认说明':'已载入本机说明';
  }
  function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
  function historyNote(text,error){$('#history-note').textContent=text;$('#history-note').className='history-note'+(error?' err':'');}
  async function taskRequest(path,body){
    var token=$('#f-token').value.trim();if(!token)throw new Error('请先填写访问口令，再读取云端记录。');
    var res=await fetch('api/tasks'+path,{method:body?'POST':'GET',headers:{'x-screen-token':token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),cache:'no-store',signal:AbortSignal.timeout(path.endsWith('/stop')||path==='/delete'?75000:30000)});
    var data;try{data=await res.json();}catch(e){throw new Error('云端任务接口返回异常（HTTP '+res.status+'）。');}
    if(!res.ok||!data.ok)throw Object.assign(new Error(data.error||'云端任务操作失败'),{httpStatus:res.status});return data;
  }
  function applySnapshot(snapshot){
    Object.keys(state).forEach(function(k){delete state[k];});
    Object.assign(state,{running:false,stop:false,active:'',rows:[],done:[],logs:[],warns:[],coverage:[],jobs:{},readyJobs:{},progress:{},config:null,complete:false,cancelling:false},snapshot||{},{running:false,cancelling:false,active:''});
    tableKey='';summaryKey='';searchRows=null;resetFilters();
    if(state.config){
      $('#f-date').value=state.config.reportDate;$('#f-time').value=state.config.reportTime||'00:00';$('#f-timezone').value=state.config.cutoffZone||'local';$('#f-skill').value=state.config.skillInstructions||window.SKILL_MD||'';$('#f-concurrency').value=String(state.config.concurrency||2);$('#skill-state').textContent='此任务使用的说明';
      $('#f-states').value=(state.config.states||[]).join(', ');$('#f-terms').value=(state.config.extraTerms||[]).join(', ');$('#f-max').value=String(state.config.maxRows||40);$$('.checks input').forEach(function(c){c.checked=state.config.tiers.includes(c.value);});
    }
    save();render();
  }
  function loadedStatus(){
    if(state.lastError){status('该任务生成失败：'+state.lastError,'err');$('#run-details').open=true;}
    else status('已载入 '+(state.reportDate||'最近一次')+' 报表，共 '+state.rows.length+' 条记录，可直接下载。',state.complete?'ok':'warn');
  }
  function renderHistory(data){
    historyTotal=data.total||0;$('#history-count').textContent=historyTotal;
    var names={completed:'已完成',running:'执行中',pending:'待继续 / 取回',failed:'失败',stopped:'已停止'};
    $('#history-list').innerHTML=data.tasks.length?'<table class="history-table"><thead><tr><th scope="col">报表日期 / 创建时间</th><th scope="col">行业</th><th scope="col">状态</th><th scope="col">进度</th><th scope="col">记录数</th><th scope="col">操作</th></tr></thead><tbody>'+data.tasks.map(function(t){
      var disabled=state.running||state.cancelling||preparing;
      var total=String(t.tiers||'').split('、').filter(Boolean).length||1,completed=t.status==='completed'?total:Math.min(total,Math.max(0,Number(t.completed_count)||0));
      return '<tr'+(t.id===state.taskId?' class="selected"':'')+'><td>'+esc(t.report_date)+'<small>'+esc(new Date(t.created_at).toLocaleString('zh-CN',{hour12:false}))+'</small></td><td>'+esc(t.tiers)+'</td><td><span class="history-status '+esc(t.status)+'">'+esc(names[t.status]||'待继续')+'</span></td><td><span class="history-progress"><progress max="'+total+'" value="'+completed+'" aria-label="行业完成进度"></progress>'+completed+'/'+total+'</span></td><td>'+t.row_count+'</td><td>'+['view','download','delete'].map(function(action){return '<button class="'+(action==='delete'?'quiet delete-button':'quiet')+'" data-task-action="'+action+'" data-task-id="'+esc(t.id)+'"'+(disabled&&action!=='download'?' disabled':'')+'>'+({view:'查看',download:'下载 Excel',delete:'删除'}[action])+'</button>';}).join('')+'</td></tr>';
    }).join('')+'</tbody></table>':'';
    $('#history-page').textContent=(historyPage+1)+' / '+Math.max(1,Math.ceil(historyTotal/10));$('#history-prev').disabled=historyBusy||!historyPage;$('#history-next').disabled=historyBusy||(historyPage+1)*10>=historyTotal;$('#history-undo').hidden=!data.canUndo;
  }
  async function refreshHistory(loadLatest){
    if(previewData||historyBusy)return;
    if(!cloudHistory){historyNote('云端任务记录尚未启用，请检查网站部署。');return;}
    if(!$('#f-token').value.trim()){historyNote('输入访问口令后，点击“登录”。');return;}
    var from=$('#history-from').value,to=$('#history-to').value;
    if(from&&to&&from>to){historyNote('开始日期不能晚于结束日期。',true);return;}
    historyBusy=true;$('#history-refresh').disabled=true;
    try{
      var data=await taskRequest('?page='+historyPage+'&from='+encodeURIComponent(from)+'&to='+encodeURIComponent(to));
      loggedIn=true;try{sessionStorage.setItem(TOKEN,$('#f-token').value.trim());}catch(e){}
      if(historyPage&&historyPage*10>=data.total){historyPage=0;data=await taskRequest('?page=0&from='+encodeURIComponent(from)+'&to='+encodeURIComponent(to));}
      if(loadLatest&&!state.running&&!state.cancelling&&!preparing){var latest=await taskRequest('/latest');if(!state.running&&!state.cancelling&&!preparing){if(latest.snapshot||!state.config||state.taskId)applySnapshot(latest.snapshot);if(latest.snapshot)loadedStatus();}}
      renderHistory(data);historyNote(data.total?'按报表日期筛选，共 '+data.total+' 个任务。':'该日期范围暂无任务；确认生成后会自动保存到云端。');
    }catch(e){if(e.httpStatus===401){loggedIn=false;try{sessionStorage.setItem(TOKEN,'');}catch(ignore){}}historyNote(e.message,true);if(!loggedIn)status('登录失败：'+e.message,'err');}
    finally{historyBusy=false;$('#history-refresh').disabled=false;$('#history-prev').disabled=!historyPage;$('#history-next').disabled=(historyPage+1)*10>=historyTotal;render();}
  }
  async function historyAction(action,id){
    if(previewData)return;
    if((state.running||state.cancelling||preparing||historyDeleting)&&action!=='download')return;
    try{
      if(action==='delete'){
        if(!window.confirm('删除这条云端任务记录？删除后 7 天内可以撤销。'))return;
        await deleteHistory({ids:[id]},id===state.taskId);return;
      }
      var data=await taskRequest('/'+id);
      if(action==='download'){R.download(R.file('xlsx',data.snapshot.rows,data.snapshot));historyNote('已发起此任务 Excel 下载。');return;}
      if(state.running||state.cancelling||preparing)return;
      applySnapshot(data.snapshot);await refreshHistory(false);loadedStatus();
    }catch(e){historyNote(e.message,true);}
  }
  async function deleteHistory(body,loadLatest){
    if(historyDeleting)return;
    historyDeleting=true;render();historyNote('正在核对后台状态并删除记录，请稍候…');
    try{var removed=await taskRequest('/delete',body);await refreshHistory(loadLatest&&!!removed.deleted);historyNote('已删除 '+removed.deleted+' 个任务。'+(removed.blocked?'另有 '+removed.blocked+' 个仍在执行或状态未确认，请先停止并稍后重试。':''),!!removed.blocked);}
    catch(e){historyNote(e.message,true);}
    finally{historyDeleting=false;render();}
  }
  function status(text,kind){$('#status').textContent=text;$('#status').className='status'+(kind?' '+kind:'');$('#copy-error').hidden=kind!=='err';$('#copy-error').textContent='复制错误信息';}
  function save(){
    try{sessionStorage.setItem(STORE,JSON.stringify(state));}
    catch(e){status('本次结果未能保存到浏览器会话，请及时下载。','warn');}
  }
  function restore(){
    try{
      var old=JSON.parse(sessionStorage.getItem(STORE)||'null');
      if(!old||!Array.isArray(old.rows)||!Array.isArray(old.done))return;
      Object.assign(state,old,{running:false,stop:false,active:''});
      ['logs','warns','coverage'].forEach(function(k){if(!Array.isArray(state[k]))state[k]=[];});
      state.warns=state.warns.map(function(w){return String(w).replace(/\bsk-[A-Za-z0-9_-]{6,}/g,'[API Key 已隐藏]');});
      if(state.lastError)state.lastError=String(state.lastError).replace(/\bsk-[A-Za-z0-9_-]{6,}/g,'[API Key 已隐藏]');
      if(!state.lastError&&state.done.some(function(d){return d.error;}))state.lastError=state.warns[state.warns.length-1]||'上次生成失败，请查看详细日志。';
      if(!state.jobs||typeof state.jobs!=='object')state.jobs={};
      if(old.running){state.complete=false;state.warns.push('上次页面在运行中关闭；可继续未完成批次。');}
    }catch(e){/* Storage is optional. */}
  }
  function visibleRows(){
    if(searchRows!==state.rows||searchIndex.length!==state.rows.length){
      searchRows=state.rows;
      searchIndex=state.rows.map(function(row,index){return {row:row,index:index,text:R.FIELDS.map(function(f){return String(row[f]==null?'':row[f]).toLowerCase();}).join('\n')};});
    }
    var keyword=$('#table-search').value.trim().toLowerCase();
    var tier=$('#table-tier').value,statusFilter=$('#table-status').value;
    return searchIndex.filter(function(item){
      var r=item.row;
      return (!tier||r['层级']===tier)&&(!statusFilter||r['状态']===statusFilter)&&
        (!keyword||item.text.includes(keyword));
    });
  }
  function resetFilters(){
    ['table-search','table-tier','table-status'].forEach(function(id){$('#'+id).value='';});
  }
  function renderTable(){
    var key=[state.rows.length,state.cutoff,state.config?state.config.cutoff:'',$('#table-search').value,$('#table-tier').value,$('#table-status').value].join('\u0001');
    if(tableKey===key&&searchRows===state.rows)return;
    tableKey=key;
    var shown=visibleRows(),filtered=$('#table-search').value.trim()||$('#table-tier').value||$('#table-status').value;
    $('#visible-count').textContent=filtered?'显示 '+shown.length+' / '+state.rows.length+' 条':state.rows.length+' 条记录';
    $('#table-reset').hidden=!filtered;
    $('#report-meta').textContent=(state.cutoff||(state.reportDate?state.reportDate:''))+(state.config?' · ':'')+'28 列完整台账'+(previewData?' · 历史数据预览':'');
    if(!shown.length){
      var title=filtered?'没有匹配的记录':state.config?'本次尚无候选记录':'报表将在这里呈现';
      var hint=filtered?'更换关键词或重置筛选，即可查看其他记录。':state.config?'已完成的记录会实时显示；结束后可下载 Excel 与摘要。':'点击「确认生成报表」，在线查看与 Excel 相同的全部 28 列。';
      $('#preview').innerHTML='<div class="sheet-empty"><strong>'+title+'</strong><p>'+hint+'</p></div>';return;
    }
    function columnName(n){return n<26?String.fromCharCode(65+n):'A'+String.fromCharCode(65+n-26);}
    function width(field){
      if(['层级','批次'].includes(field))return 90;
      if(field==='状态')return 120;
      if(field==='公开事实与限制')return 460;
      if(['建议核查','匹配说明'].includes(field))return 340;
      if(/事实[1-5]|联络依据|LinkedIn.*主页|LinkedIn定向搜索|补充核验链接/.test(field))return 330;
      if(['美国主体或项目','位置或范围'].includes(field))return 280;
      return 180;
    }
    var totalWidth=48+R.FIELDS.reduce(function(n,f){return n+width(f);},0);
    var html='<table aria-label="美国全量筛查，与下载 Excel 相同的 28 列" style="width:'+totalWidth+'px"><colgroup><col style="width:48px">'+R.FIELDS.map(function(f){return '<col style="width:'+width(f)+'px">';}).join('')+'</colgroup><thead><tr><th class="row-number" scope="col">#</th>'+R.FIELDS.map(function(f,i){return '<th scope="col"><span class="column-letter" aria-hidden="true">'+columnName(i)+'</span>'+esc(f)+'</th>';}).join('')+'</tr></thead><tbody>';
    shown.forEach(function(item){
      html+='<tr><td class="row-number">'+(item.index+1)+'</td>'+R.FIELDS.map(function(f){
        var value=String(item.row[f]==null?'':item.row[f]);
        var cls=f==='层级'?'tier-cell':f==='状态'?'status-cell'+(value==='优先核查'?' priority-cell':''):'';
        var text=esc(value);
        if(/^https?:\/\//i.test(value)){
          try{var u=new URL(value);if(!u.username&&!u.password)text='<a href="'+esc(u.href)+'" target="_blank" rel="noopener noreferrer">'+text+'</a>';}catch(e){/* Keep malformed URLs as text. */}
        }
        return '<td'+(cls?' class="'+cls+'"':'')+'>'+text+'</td>';
      }).join('')+'</tr>';
    });
    $('#preview').innerHTML=html+'</tbody></table>';
  }
  function render(){
    var selected=state.config?state.config.tiers:$$('.checks input:checked').map(function(x){return x.value;});
    $('#track').innerHTML=selected.map(function(t){
      var d=state.done.find(function(v){return v.batch===t;});
      var cls=d?(d.error?'err':'done'):(state.running&&controllers[t]?'running':'');
      return '<div class="batch '+cls+'"><b>'+t+'</b><span>'+(d?(d.error?'未完成':d.rows+' 行'):(cls==='running'?'运行中':'待执行'))+'</span></div>';
    }).join('');
    $('#count').textContent=state.rows.length;
    $('#result-note').textContent='条记录 · '+(state.running?'生成中':state.config?(state.complete?'所选批次完成':'部分结果 / 未完成'):'确认后生成');
    $$('.downloads button').forEach(function(b){b.disabled=state.running||!state.config;});
    $('#start').disabled=state.running||state.cancelling||preparing||historyDeleting||!backendReady||cloudHistory&&!loggedIn;
    $('#login').hidden=loggedIn;$('#login').disabled=historyBusy||preparing||state.running;$('#login').textContent=historyBusy?'登录中…':'登录';
    $('#logout').hidden=!loggedIn;$('#logout').disabled=state.running||state.cancelling||historyBusy||historyDeleting||preparing;
    $('#login-state').textContent=loggedIn?'已登录 · 云端记录已连接':'登录后查看云端报表';
    var hasJobs=Object.keys(state.jobs||{}).length>0||state.stopPending||cloudHistory&&state.taskId&&!state.complete&&!state.stop;
    $('#stop').disabled=!!previewData||state.cancelling||(!state.running&&!hasJobs);$('#stop').textContent=state.cancelling?'停止中…':'停止生成';
    $('#clear').disabled=state.running||state.cancelling||preparing||historyDeleting;
    $('#resume').disabled=state.running||state.cancelling||preparing||historyDeleting||!backendReady||!state.config||state.complete;
    $('#resume').hidden=state.running||!state.config||state.complete||!!previewData;
    $('#stop').hidden=false;
    $('#history-delete').disabled=state.running||state.cancelling||preparing||historyDeleting||!cloudHistory||!($('#history-from').value||$('#history-to').value);
    $$('#history-list [data-task-action]').forEach(function(b){b.disabled=(state.running||state.cancelling||preparing||historyDeleting)&&b.dataset.taskAction!=='download';});
    $$('.form input').forEach(function(i){i.disabled=state.running;});
    $('#f-token').disabled=state.running||loggedIn;
    ['f-timezone','f-skill','f-concurrency','use-now','save-skill','reset-skill'].forEach(function(id){$('#'+id).disabled=state.running;});
    $('#logbox').innerHTML=state.logs.concat(state.warns.map(function(w){return '[告警] '+w;})).map(function(l){return '<div>'+esc(l)+'</div>';}).join('')||'<div class="empty">尚无日志</div>';
    if(state.running&&!state.stop&&Object.keys(controllers).length)status('正在生成 '+Object.keys(controllers).join('、')+'，已完成 '+state.done.filter(function(d){return !d.error;}).length+'/'+selected.length+' 个行业…','warn');
    renderTable();
    renderProgress();
    var sk=[state.rows.length,state.done.length,state.warns.length,state.complete,state.finishedAt,state.startedAt].join('|');
    if(summaryKey!==sk){summaryKey=sk;$('#report-summary').textContent=state.config?R.summary(state.rows,state):'';}
  }
  function renderProgress(){
    var tiers=preparing?$$('.checks input:checked').map(function(c){return c.value;}):state.config&&state.config.tiers||[];
    $('#run-progress').hidden=!tiers.length;
    if(!tiers.length)return;
    var count=preparing?0:tiers.filter(function(t){return state.done.some(function(d){return d.batch===t&&!d.error;});}).length;
    var percent=Math.round(count/tiers.length*100),stages=state.progress||{};
    var title=preparing?'正在创建任务':state.cancelling?'正在停止任务':state.complete?'报表生成完成':state.stop?(state.stopPending?'已请求停止，正在核对后台':'任务已停止'):state.lastError?'任务未完成':state.running?'正在生成报表':'任务待继续 / 取回';
    $('#run-progress').className='task-progress'+(state.stop?' stopped':state.lastError?' failed':'');$('#run-progress-title').textContent=title;
    $('#run-progress-ratio').textContent=count+' / '+tiers.length+' · '+percent+'%';$('#run-progress-bar').max=tiers.length;$('#run-progress-bar').value=count;
    $('#run-progress-note').textContent='已完成 '+count+' 个行业，已保存 '+state.rows.length+' 条记录。'+(state.stopPending?'后台状态尚未完全确认，请稍后重试停止。':'');
    var names={submitting:'提交中',queued:'后台排队',processing:'检索与整理中',ready:'后台已结束，待取回',completed:'已完成',failed:'未完成',stopped:'已停止'};
    $('#run-progress-batches').innerHTML=tiers.map(function(t){var d=state.done.find(function(x){return x.batch===t;}),stage=d&&!d.error?'completed':stages[t]||'';if(state.stop&&stage!=='completed'&&stage!=='ready')stage=state.stopPending?'processing':'stopped';return '<span class="'+esc(stage)+'"><b>'+esc(t)+'</b> '+esc(names[stage]||(d&&d.error?'未完成':'等待执行'))+'</span>';}).join('');
  }
  async function health(){
    try{
      var res=await fetch('api/health',{cache:'no-store',signal:AbortSignal.timeout(15000)});
      if(!res.ok)throw new Error('HTTP '+res.status);
      var h=await res.json();backendReady=h.ready===true;
      cloudHistory=h.cloudHistory===true;
      if(Number.isInteger(h.maxRows)&&h.maxRows>0){$('#f-max').max=h.maxRows;if(Number($('#f-max').value)>h.maxRows)$('#f-max').value=String(h.maxRows);}
      $('#health').className='health '+(backendReady?'ready':'bad');
      $('#health-text').textContent=backendReady?'接口配置已填写':'服务尚未就绪';
      if(!backendReady)status('后端配置不完整，请配置并重新部署后刷新。','err');
      else if(!state.running&&state.lastError){status('生成失败：'+state.lastError,'err');$('#run-details').open=true;}
      else if(!state.config)status('选择范围后，点击「确认生成报表」。');
    }catch(e){
      backendReady=false;$('#health').className='health bad';$('#health-text').textContent='服务未连接';
      status('无法连接 /api/health。请通过已部署的 Cloudflare 网站网址访问。','err');
    }render();if(cloudHistory)refreshHistory(true);else historyNote('云端任务记录尚未启用，请检查网站部署。');
  }
  function readForm(){
    var max=Number($('#f-max').value),token=$('#f-token').value.trim();
    var tiers=$$('.checks input:checked').map(function(x){return x.value;});
    var states=Array.from(new Set($('#f-states').value.toUpperCase().split(/[,，、\s]+/).filter(Boolean)));
    var valid='AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' ');
    if(!token)throw new Error('请填写访问口令。');
    if(!tiers.length)throw new Error('请至少选择一个行业。');
    if(!Number.isInteger(max)||max<1||max>100)throw new Error('每批行数须为 1–100 的整数。');
    if(states.some(function(s){return valid.indexOf(s)<0;}))throw new Error('覆盖范围请填写两位美国州缩写，例如 TX, CA。');
    var terms=$('#f-terms').value.split(/[,，;；]+/).map(function(s){return s.trim();}).filter(Boolean);
    if(terms.length>4)throw new Error('补充检索词最多 4 个。');
    if(terms.some(function(t){return t.length>200;}))throw new Error('每项补充检索词最多 200 字符。');
    var concurrency=Number($('#f-concurrency').value||2);
    if(![1,2,3].includes(concurrency))throw new Error('并行行业数须为 1、2 或 3。');
    var skill=$('#f-skill').value.trim();
    if(!skill||skill.length>30000)throw new Error('Skill 说明不能为空，且最多 30000 字符。');
    return {token:token,config:Object.assign({tiers:tiers,states:states,extraTerms:terms,maxRows:max,concurrency:concurrency,skillInstructions:skill},readCutoff())};
  }
  function identity(r){return JSON.stringify(['集团','美国主体或项目','位置或范围'].map(function(k){return String(r[k]||'').trim().toLowerCase();}));}
  function merge(rows){
    var tiers=state.config.tiers,byId=new Map(state.rows.map(function(r){return [identity(r),r];}));
    rows.forEach(function(r){var key=identity(r),old=byId.get(key);if(!old||tiers.indexOf(r['层级'])<tiers.indexOf(old['层级']))byId.set(key,r);});
    state.rows=Array.from(byId.values()).sort(function(a,b){return tiers.indexOf(a['层级'])-tiers.indexOf(b['层级']);});
  }
  async function run(resume){
    if(state.running||state.cancelling||preparing||historyDeleting||!backendReady||previewData)return;
    if(cloudHistory&&!loggedIn){status('请先点击“登录”，再确认生成报表。','err');return;}
    var token,cfg;
    try{
      if(resume){if(!state.config||state.complete)return;token=$('#f-token').value.trim();if(!token)throw new Error('请填写访问口令。');var parallel=Number($('#f-concurrency').value||2);if(![1,2,3].includes(parallel))throw new Error('并行行业数须为 1、2 或 3。');cfg=Object.assign({},state.config,{concurrency:parallel});state.config=cfg;}
      else{var form=readForm();token=form.token;cfg=form.config;}
      if(!resume&&Object.keys(state.jobs||{}).length)throw new Error('仍有已提交的后台任务，请先点击「继续未完成批次」取回或停止任务，再重新生成。');
    }catch(e){status(e.message,'err');return;}
    var cloudTaskId=null;
    if(cloudHistory){
      preparing=true;render();
      try{
        var task=await taskRequest(resume&&state.taskId?'/'+state.taskId+'/resume':'',{config:cfg});
        cloudTaskId=task.snapshot.taskId;
        if(resume){applySnapshot(task.snapshot);cfg=Object.assign({},task.snapshot.config,{concurrency:cfg.concurrency});state.config=cfg;}
      }catch(e){status('无法保存云端任务：'+e.message,'err');preparing=false;render();return;}
      preparing=false;
    }
    try{sessionStorage.setItem(TOKEN,token);}catch(e){/* optional */}
    if(!resume){resetFilters();Object.assign(state,{taskId:cloudTaskId,rows:[],done:[],logs:[],warns:[],coverage:[],jobs:{},readyJobs:{},progress:{},stopPending:false,config:cfg,skillInstructions:cfg.skillInstructions,complete:false,startedAt:new Date().toISOString(),finishedAt:'',reportDate:cfg.reportDate,reportTime:cfg.reportTime,cutoff:cfg.cutoffDisplay,states:cfg.states.join('、')||'美国 50 州及 DC'});}
    state.progress=state.progress||{};
    state.running=true;state.stop=false;state.finishedAt='';state.lastError='';save();render();
    if(cloudHistory)refreshHistory(false);
    var queue=cfg.tiers.filter(function(t){return !state.done.some(function(d){return d.batch===t&&!d.error;});}),halt=false;
    async function batch(tier){
        state.done=state.done.filter(function(d){return d.batch!==tier;});
        var controller=new AbortController();controllers[tier]=controller;
        state.progress[tier]='submitting';
        var started=Date.now(),polls=0,retries=0;
        var timer=setTimeout(function(){controller.abort();},1200000);
        status('正在并行生成 '+Object.keys(controllers).join('、')+'，已完成 '+state.done.filter(function(d){return !d.error;}).length+'/'+cfg.tiers.length+' 个行业…','warn');render();
        try{
          var data;
          while(true){
            var job=state.jobs&&state.jobs[tier];
            var res;
            try{res=await fetch('api/screen',{method:'POST',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(45000)]),headers:{'Content-Type':'application/json','x-screen-token':token},body:JSON.stringify(Object.assign({},cfg,{taskId:state.taskId||undefined,batch:tier,responseId:job||undefined}))});}
            catch(e){
              if(job&&!controller.signal.aborted&&retries++<3){await pause(1000*Math.pow(2,retries),controller.signal);continue;}
              throw e;
            }
            var raw=await res.text();
            try{data=JSON.parse(raw);}catch(e){data={error:'服务器返回非 JSON 响应（HTTP '+res.status+'），可继续未完成批次。'};}
            if(!res.ok||!data.ok){
              if(data.restartRequired)delete state.jobs[tier];
              if(data.taskStopped){state.stop=true;Object.values(controllers).forEach(function(c){c.abort();});}
              var quota=data.diagnostics&&data.diagnostics.code==='insufficient_quota';
              if(job&&!data.restartRequired&&!quota&&(res.status===429||res.status>=500)&&retries++<3){await pause(1000*Math.pow(2,retries),controller.signal);continue;}
              if([401,403,409,429].includes(res.status)||quota||data.diagnostics&&[400,401,403,404].includes(data.diagnostics.upstreamStatus))halt=true;
              throw new Error(data.error||'HTTP '+res.status);
            }
            retries=0;
            if(!data.pending)break;
            if(!data.responseId&&!(data.taskPending&&state.taskId))throw new Error('后台任务缺少编号。');
            var phase=data.status==='queued'?'queued':'processing',checkpoint=state.progress[tier]!==phase;
            if(data.responseId&&state.jobs[tier]!==data.responseId){state.jobs[tier]=data.responseId;checkpoint=true;}
            state.progress[tier]=phase;if(checkpoint)save();renderProgress();
            polls++;
            await pause(Math.min(Math.max(Number(data.retryAfterMs)||2500,1000)*(polls<5?1:polls<15?2:3),10000),controller.signal);
          }
          if(!Array.isArray(data.rows))throw new Error('服务器返回的 rows 不是数组。');
          delete state.jobs[tier];
          state.progress[tier]='completed';
          var before=state.rows.length;merge(data.rows);
          state.done.push({batch:tier,rows:data.rows.length,elapsedMs:Date.now()-started});
          state.coverage.push(Object.assign({},data.coverage,{batch:tier,model:data.config&&data.config.model,responseId:data.config&&data.config.responseId,usage:data.usage||null}));
          state.logs.push('['+tier+'] '+new Date().toISOString()+' · '+data.rows.length+' 行，去重后新增 '+(state.rows.length-before)+' 行 · '+((Date.now()-started)/1000).toFixed(1)+' 秒');
          (data.warnings||[]).forEach(function(w){state.warns.push('['+tier+'] '+w);});
        }catch(e){
          state.progress[tier]=state.stop?'stopped':'failed';
          state.done.push({batch:tier,rows:0,error:true});
          var message='['+tier+'] '+(state.stop?'用户停止：本批未完成':e.name==='AbortError'||e.name==='TimeoutError'?'请求超时；本批未完成':e.message);
          state.lastError+=(state.lastError?'\n':'')+message;state.warns.push(message);
        }finally{clearTimeout(timer);delete controllers[tier];save();render();if(cloudHistory)refreshHistory(false);}
    }
    async function worker(){while(queue.length&&!state.stop&&!halt)await batch(queue.shift());}
    try{
      activeTasks=Array.from({length:Math.min(Number(cfg.concurrency)||2,3,queue.length)},worker);
      await Promise.all(activeTasks);
    }finally{
      activeTasks=[];
      state.running=false;state.active='';state.finishedAt=new Date().toISOString();
      state.complete=cfg.tiers.every(function(t){return state.done.some(function(d){return d.batch===t&&!d.error;});});
      if(cloudHistory&&state.taskId&&!state.cancelling){try{var stored=await taskRequest('/'+state.taskId);applySnapshot(stored.snapshot);}catch(e){state.warns.push('云端读取未完成：'+e.message);}}
      save();render();
      if(state.lastError&&!state.stop){status('生成失败：'+state.lastError,'err');$('#run-details').open=true;}
      else if(state.complete&&!state.rows.length){status('本次检索完成，但没有符合证据要求的记录。可下载空表与检索摘要，请查看生成详情。','warn');$('#run-details').open=true;}
      else status(state.complete?'报表生成完成，共 '+state.rows.length+' 条记录。可下载 Excel、CSV 或 ZIP。':'生成未完成，已保留 '+state.rows.length+' 条记录。可下载部分结果，或继续未完成批次。',state.complete?'ok':'warn');
      if(cloudHistory)refreshHistory(false);
    }
  }
  function pause(ms,signal){
    return new Promise(function(resolve,reject){
      var onAbort=function(){clearTimeout(id);signal.removeEventListener('abort',onAbort);reject(new DOMException('已停止','AbortError'));};
      var id=setTimeout(function(){signal.removeEventListener('abort',onAbort);resolve();},ms);
      if(signal.aborted)onAbort();else signal.addEventListener('abort',onAbort,{once:true});
    });
  }
  async function stopRun(){
    if(state.cancelling)return;
    if(!$('#f-token').value.trim()){status('请先填写访问口令，再停止后台任务。','err');return;}
    state.stop=true;state.cancelling=true;
    var cfg=state.config,token=$('#f-token').value.trim();
    Object.keys(controllers).forEach(function(t){controllers[t].abort();});render();
    try{
      await Promise.allSettled(activeTasks);
      if(cloudHistory&&state.taskId){var stopped=await taskRequest('/'+state.taskId+'/stop',{});applySnapshot(stopped.snapshot);status(state.stopPending?'已请求停止，部分后台状态仍未确认；请稍后重试停止。':Object.keys(state.readyJobs||{}).length?'后台已结束，可继续取回结果，也可删除此记录。':'已停止云端任务，已生成的表格仍可下载。','warn');refreshHistory(false);return;}
      var jobs=Object.entries(state.jobs||{});
      var cancelled=await Promise.allSettled(jobs.map(async function(entry){
        var tier=entry[0],job=entry[1];
        var res=await fetch('api/screen',{method:'POST',headers:{'Content-Type':'application/json','x-screen-token':token},body:JSON.stringify(Object.assign({},cfg,{batch:tier,responseId:job,action:'cancel'})),signal:AbortSignal.timeout(30000)});
        var data=await res.json();
        if(!res.ok||!data.ok)throw new Error('未确认后台取消');
        if(data.cancelled&&state.jobs[tier]===job)delete state.jobs[tier];
      }));
      if(cancelled.some(function(r){return r.status==='rejected';}))throw new Error('未确认全部任务取消');
      status(jobs.length?'已停止；成功批次已保留。尚未取消的任务可继续取回。':'已停止页面等待。未取得任务编号的请求可能仍在 OpenAI 执行。','warn');
    }catch(e){var warning='未确认 OpenAI 任务取消，继续时会先查询原任务，避免重复提交。';state.warns.push(warning);status(warning,'warn');}
    finally{state.cancelling=false;save();render();}
  }
  if(previewData)Object.assign(state,previewData,{running:false,active:''});else restore();
  state.jobs=state.jobs||{};state.cancelling=false;
  $('#f-timezone').value='local';setCurrentTime();initializeSkill();
  if(state.config&&state.config.cutoffZone)$('#f-timezone').value=state.config.cutoffZone;
  $('#f-concurrency').value=String(state.config&&state.config.concurrency||2);
  if(state.config&&state.config.reportDate){$('#f-date').value=state.config.reportDate;$('#f-time').value=state.config.reportTime||'00:00';}
  $('#table-status').innerHTML='<option value="">全部状态</option>'+(window.SPEC.statuses||[]).map(function(s){return '<option value="'+esc(s.name)+'">'+esc(s.name)+'</option>';}).join('');
  try{$('#f-token').value=sessionStorage.getItem(TOKEN)||'';}catch(e){/* optional */}
  $('#start').addEventListener('click',function(){run(false);});
  $('#copy-error').addEventListener('click',async function(){
    try{await navigator.clipboard.writeText($('#status').textContent);$('#copy-error').textContent='已复制';}
    catch(e){$('#copy-error').textContent='请选中红色提示文字复制';}
  });
  $('#resume').addEventListener('click',function(){run(true);});
  $('#stop').addEventListener('click',stopRun);
  $('#use-now').addEventListener('click',setCurrentTime);
  $('#f-skill').addEventListener('input',function(){$('#skill-state').textContent='已修改；下次生成使用';});
  $('#save-skill').addEventListener('click',function(){
    if(state.running)return;
    var text=$('#f-skill').value;
    if(!text.trim()||text.length>30000){status('Skill 不能为空，且最多 30000 字符。','err');return;}
    try{localStorage.setItem(SKILL_STORE,text);$('#skill-state').textContent='已保存到此浏览器';}catch(e){status('无法保存到本机，但本次生成仍使用编辑框中的说明。','warn');}
  });
  $('#reset-skill').addEventListener('click',function(){if(state.running)return;$('#f-skill').value=window.SKILL_MD||'';try{localStorage.removeItem(SKILL_STORE);}catch(e){}$('#skill-state').textContent='已恢复默认说明';});
  $('#clear').addEventListener('click',function(){
    if(state.running||state.cancelling||preparing||historyDeleting||previewData)return;
    if(Object.keys(state.jobs||{}).length){status('仍有后台任务，请先继续取回结果或停止任务后再清空。','err');return;}
    resetFilters();
    Object.assign(state,{taskId:null,rows:[],done:[],logs:[],warns:[],coverage:[],jobs:{},readyJobs:{},progress:{},stopPending:false,config:null,complete:false,startedAt:'',finishedAt:'',cutoff:'',states:'',reportDate:'',reportTime:'',skillInstructions:'',lastError:''});
    save();render();status('已清空，可以重新确认生成。');
  });
  ['csv','xlsx','zip','summary'].forEach(function(kind){$('#dl-'+kind).addEventListener('click',function(){
    if(state.running||!state.config)return;
    try{R.download(R.file(kind,state.rows,state));status('已发起文件下载。','ok');}catch(e){status('导出失败：'+e.message,'err');}
  });});
  $$('.checks input').forEach(function(el){el.addEventListener('change',render);});
  $('#table-search').addEventListener('input',renderTable);
  ['table-tier','table-status'].forEach(function(id){$('#'+id).addEventListener('change',renderTable);});
  $('#table-reset').addEventListener('click',function(){resetFilters();renderTable();});
  $('#history-refresh').addEventListener('click',function(){refreshHistory(true);});
  $('#login').addEventListener('click',function(){refreshHistory(true);});
  $('#f-token').addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();refreshHistory(true);}});
  $('#logout').addEventListener('click',function(){
    if(state.running||state.cancelling||historyBusy||historyDeleting||preparing)return;
    loggedIn=false;$('#f-token').value='';applySnapshot(null);historyTotal=0;historyPage=0;renderHistory({tasks:[],total:0,canUndo:false});
    try{sessionStorage.setItem(TOKEN,'');}catch(e){}
    render();historyNote('已退出，输入访问口令后点击“登录”。');status('已退出登录，云端任务与报表仍保留。');
  });
  ['history-from','history-to'].forEach(function(id){$('#'+id).addEventListener('change',function(){historyPage=0;render();refreshHistory(false);});});
  $('#history-reset').addEventListener('click',function(){$('#history-from').value='';$('#history-to').value='';historyPage=0;render();refreshHistory(false);});
  $('#history-prev').addEventListener('click',function(){if(historyPage){historyPage--;refreshHistory(false);}});
  $('#history-next').addEventListener('click',function(){if((historyPage+1)*10<historyTotal){historyPage++;refreshHistory(false);}});
  $('#history-list').addEventListener('click',function(e){var button=e.target.closest('[data-task-action]');if(button)historyAction(button.dataset.taskAction,button.dataset.taskId);});
  $('#history-delete').addEventListener('click',async function(){
    if(state.running||state.cancelling||preparing||historyDeleting)return;
    var from=$('#history-from').value,to=$('#history-to').value;if(!from&&!to)return;
    if(!window.confirm('删除所选报表日期范围内的云端任务？正在执行或尚未取回的任务会保留；删除后 7 天内可撤销。'))return;
    await deleteHistory({from:from,to:to},true);
  });
  $('#history-undo').addEventListener('click',async function(){try{var data=await taskRequest('/undo',{});await refreshHistory(false);historyNote('已恢复 '+data.restored+' 个任务。');}catch(e){historyNote(e.message,true);}});
  render();
  if(previewData){$('#health-text').textContent='界面预览 · 不调用 API';status('历史数据预览：'+(state.reportDate||'')+' 版；可试填日期和 Skill，正式生成需配置 OpenAI。');}else health();
  window.SimpleApp={state:state,run:run,render:render,FIELDS:R.FIELDS,visibleRows:function(){return visibleRows().map(function(item){return item.row;});},csvText:function(){return R.csv(state.rows);},summaryText:function(){return R.summary(state.rows,state);}};
})();
