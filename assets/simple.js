/* Confirm -> run selected batches -> export a saved report snapshot. */
(function () {
  'use strict';
  var R=window.ReportFiles, STORE='us-simple-openai-v3', TOKEN='us-simple-token';
  var $=function(s){return document.querySelector(s);};
  var $$=function(s){return Array.prototype.slice.call(document.querySelectorAll(s));};
  var state={running:false,stop:false,active:'',rows:[],done:[],logs:[],warns:[],coverage:[],config:null,complete:false};
  var controller=null, backendReady=false;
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
    var keyword=$('#table-search').value.trim().toLowerCase();
    var tier=$('#table-tier').value,statusFilter=$('#table-status').value;
    return state.rows.map(function(row,index){return {row:row,index:index};}).filter(function(item){
      var r=item.row;
      return (!tier||r['层级']===tier)&&(!statusFilter||r['状态']===statusFilter)&&
        (!keyword||R.FIELDS.some(function(field){return String(r[field]==null?'':r[field]).toLowerCase().includes(keyword);}));
    });
  }
  function resetFilters(){
    ['table-search','table-tier','table-status'].forEach(function(id){$('#'+id).value='';});
  }
  function renderTable(){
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
      var cls=d?(d.error?'err':'done'):(state.running&&state.active===t?'running':'');
      return '<div class="batch '+cls+'"><b>'+t+'</b><span>'+(d?(d.error?'未完成':d.rows+' 行'):(cls==='running'?'运行中':'待执行'))+'</span></div>';
    }).join('');
    $('#count').textContent=state.rows.length;
    $('#result-note').textContent='条记录 · '+(state.running?'生成中':state.config?(state.complete?'所选批次完成':'部分结果 / 未完成'):'确认后生成');
    $$('.downloads button').forEach(function(b){b.disabled=state.running||!state.config;});
    $('#start').disabled=state.running||state.cancelling||!backendReady;
    $('#stop').disabled=!state.running||state.stop;
    $('#clear').disabled=state.running||state.cancelling;
    $('#resume').disabled=state.running||!backendReady||!state.config||state.complete;
    $('#resume').hidden=state.running||!state.config||state.complete||!!previewData;
    $('#stop').hidden=!state.running;
    $$('.form input').forEach(function(i){i.disabled=state.running;});
    ['f-timezone','f-skill','use-now','save-skill','reset-skill'].forEach(function(id){$('#'+id).disabled=state.running;});
    $('#logbox').innerHTML=state.logs.concat(state.warns.map(function(w){return '[告警] '+w;})).map(function(l){return '<div>'+esc(l)+'</div>';}).join('')||'<div class="empty">尚无日志</div>';
    renderTable();
    $('#report-summary').textContent=state.config?R.summary(state.rows,state):'';
  }
  async function health(){
    try{
      var res=await fetch('api/health',{cache:'no-store',signal:AbortSignal.timeout(15000)});
      if(!res.ok)throw new Error('HTTP '+res.status);
      var h=await res.json();backendReady=h.ready===true;
      if(Number.isInteger(h.maxRows)&&h.maxRows>0){$('#f-max').max=h.maxRows;if(Number($('#f-max').value)>h.maxRows)$('#f-max').value=String(h.maxRows);}
      $('#health').className='health '+(backendReady?'ready':'bad');
      $('#health-text').textContent=backendReady?'接口配置已填写':'服务尚未就绪';
      if(!backendReady)status('后端配置不完整，请配置并重新部署后刷新。','err');
      else if(!state.running&&state.lastError){status('生成失败：'+state.lastError,'err');$('#run-details').open=true;}
      else if(!state.config)status('选择范围后，点击「确认生成报表」。');
    }catch(e){
      backendReady=false;$('#health').className='health bad';$('#health-text').textContent='服务未连接';
      status('无法连接 /api/health。请通过已部署的 Cloudflare Pages 网址访问。','err');
    }render();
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
    var skill=$('#f-skill').value.trim();
    if(!skill||skill.length>30000)throw new Error('Skill 说明不能为空，且最多 30000 字符。');
    return {token:token,config:Object.assign({tiers:tiers,states:states,extraTerms:terms,maxRows:max,skillInstructions:skill},readCutoff())};
  }
  function identity(r){return JSON.stringify(['集团','美国主体或项目','位置或范围'].map(function(k){return String(r[k]||'').trim().toLowerCase();}));}
  function merge(rows){
    var keys=new Set(state.rows.map(identity));
    rows.forEach(function(r){var key=identity(r);if(!keys.has(key)){state.rows.push(r);keys.add(key);}});
  }
  async function run(resume){
    if(state.running||state.cancelling||!backendReady||previewData)return;
    var token,cfg;
    try{
      if(resume){if(!state.config||state.complete)return;token=$('#f-token').value.trim();if(!token)throw new Error('请填写访问口令。');cfg=state.config;}
      else{var form=readForm();token=form.token;cfg=form.config;}
    }catch(e){status(e.message,'err');return;}
    try{sessionStorage.setItem(TOKEN,token);}catch(e){/* optional */}
    if(!resume){resetFilters();Object.assign(state,{rows:[],done:[],logs:[],warns:[],coverage:[],jobs:{},config:cfg,skillInstructions:cfg.skillInstructions,complete:false,startedAt:new Date().toISOString(),finishedAt:'',reportDate:cfg.reportDate,reportTime:cfg.reportTime,cutoff:cfg.cutoffDisplay,states:cfg.states.join('、')||'美国 50 州及 DC'});}
    state.running=true;state.stop=false;state.finishedAt='';state.lastError='';save();render();
    try{
      for(var i=0;i<cfg.tiers.length;i++){
        if(state.stop)break;
        var tier=cfg.tiers[i];
        if(state.done.some(function(d){return d.batch===tier&&!d.error;}))continue;
        state.done=state.done.filter(function(d){return d.batch!==tier;});
        state.active=tier;status('正在生成 '+tier+'（'+(i+1)+'/'+cfg.tiers.length+'）…','warn');render();
        controller=new AbortController();
        var timer=setTimeout(function(){if(controller)controller.abort();},1200000);
        try{
          var data;
          while(true){
            var job=state.jobs&&state.jobs[tier];
            var res=await fetch('api/screen',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json','x-screen-token':token},body:JSON.stringify(Object.assign({},cfg,{batch:tier,responseId:job||undefined}))});
            var raw=await res.text();
            try{data=JSON.parse(raw);}catch(e){throw new Error('服务器返回非 JSON 响应（HTTP '+res.status+'），可继续未完成批次。');}
            if(!res.ok||!data.ok){if(data.restartRequired&&state.jobs)delete state.jobs[tier];throw new Error(data.error||'HTTP '+res.status);}
            if(!data.pending)break;
            if(!data.responseId)throw new Error('后台任务缺少编号。');
            state.jobs[tier]=data.responseId;save();
            status('OpenAI 正在联网检索 '+tier+'，可稍后继续取回结果…','warn');
            await pause(Math.min(Math.max(Number(data.retryAfterMs)||2500,1000),10000),controller.signal);
          }
          delete state.jobs[tier];
          if(!Array.isArray(data.rows))throw new Error('服务器返回的 rows 不是数组。');
          var before=state.rows.length;merge(data.rows);
          state.done.push({batch:tier,rows:state.rows.length-before});
          state.coverage.push(Object.assign({},data.coverage,{batch:tier,model:data.config&&data.config.model,responseId:data.config&&data.config.responseId,usage:data.usage||null}));
          state.logs.push('['+tier+'] '+new Date().toISOString()+' · '+data.rows.length+' 行，去重后新增 '+(state.rows.length-before)+' 行');
          (data.warnings||[]).forEach(function(w){state.warns.push('['+tier+'] '+w);});
        }catch(e){
          state.done.push({batch:tier,rows:0,error:true});
          state.lastError='['+tier+'] '+(state.stop?'用户停止：本批未完成':e.name==='AbortError'?'请求超时；本批未完成':e.message);
          state.warns.push(state.lastError);break;
        }finally{clearTimeout(timer);controller=null;save();render();}
      }
    }finally{
      state.running=false;state.active='';state.finishedAt=new Date().toISOString();
      state.complete=cfg.tiers.every(function(t){return state.done.some(function(d){return d.batch===t&&!d.error;});});
      save();render();
      if(state.lastError&&!state.stop){status('生成失败：'+state.lastError,'err');$('#run-details').open=true;}
      else status(state.complete?'报表生成完成，共 '+state.rows.length+' 条记录。可下载 Excel、CSV 或 ZIP。':'生成未完成，已保留 '+state.rows.length+' 条记录。可下载部分结果，或继续未完成批次。',state.complete?'ok':'warn');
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
    state.stop=true;state.cancelling=true;
    var tier=state.active,job=state.jobs&&state.jobs[tier],cfg=state.config;
    if(controller)controller.abort();render();
    try{
      if(job){
        var res=await fetch('api/screen',{method:'POST',headers:{'Content-Type':'application/json','x-screen-token':$('#f-token').value.trim()},body:JSON.stringify(Object.assign({},cfg,{batch:tier,responseId:job,action:'cancel'})),signal:AbortSignal.timeout(30000)});
        var data=await res.json();
        if(!res.ok||!data.ok)throw new Error('未确认后台取消');
        if(data.cancelled&&state.jobs[tier]===job)delete state.jobs[tier];
        status(data.cancelled?'已停止，成功批次已保留。':'后台可能已完成，可继续取回结果。','warn');
      }else status('已停止页面等待。已提交的请求可能仍在 OpenAI 执行。','warn');
    }catch(e){state.warns.push('未确认 OpenAI 任务取消，继续时会先查询原任务，避免重复提交。');}
    finally{state.cancelling=false;save();render();}
  }
  if(previewData)Object.assign(state,previewData,{running:false,active:''});else restore();
  state.jobs=state.jobs||{};state.cancelling=false;
  $('#f-timezone').value='local';setCurrentTime();initializeSkill();
  if(state.config&&state.config.cutoffZone)$('#f-timezone').value=state.config.cutoffZone;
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
    if(state.running||state.cancelling||previewData)return;
    resetFilters();
    Object.assign(state,{rows:[],done:[],logs:[],warns:[],coverage:[],jobs:{},config:null,complete:false,startedAt:'',finishedAt:'',cutoff:'',states:'',reportDate:'',reportTime:'',skillInstructions:'',lastError:''});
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
  render();
  if(previewData){$('#health-text').textContent='界面预览 · 不调用 API';status('历史数据预览：'+(state.reportDate||'')+' 版；可试填日期和 Skill，正式生成需配置 OpenAI。');}else health();
  window.SimpleApp={state:state,run:run,render:render,FIELDS:R.FIELDS,visibleRows:function(){return visibleRows().map(function(item){return item.row;});},csvText:function(){return R.csv(state.rows);},summaryText:function(){return R.summary(state.rows,state);}};
})();
