import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import worker from '../_worker.js';
const fields=JSON.parse(readFileSync(new URL('../data/spec.json',import.meta.url))).fields.map(f=>f.n);
const row=()=>Object.assign(Object.fromEntries(fields.map(k=>[k,''])),{'层级':'P0','状态':'优先核查','集团':'测试集团','美国主体或项目':'Factory','位置或范围':'TX','公开事实与限制':'待核事项','事实1':'https://example.com/Project','事实2':'https://example.com/Project#page=2'});
const cfg={batch:'P0',tiers:['P0'],states:[],extraTerms:[],maxRows:40,cutoff:'2026-12-01T09:00:00.000Z',skillInstructions:'只关注厂房改造，未知事项留空。'};
const request=(body=cfg,token='secret')=>new Request('https://test.invalid/api/screen',{method:'POST',headers:{'Content-Type':'application/json','x-screen-token':token},body:JSON.stringify(body)});
const env=()=>({SCREEN_TOKEN:'secret',OPENAI_API_KEY:'api-test-key',OPENAI_MODEL:'test-model'});
test('whitespace-only key is not reported as ready',async()=>{
  const configured={...env(),OPENAI_API_KEY:'   '};
  assert.equal((await(await worker.fetch(new Request('https://test.invalid/api/health'),configured)).json()).ready,false);
  assert.equal((await worker.fetch(request(),configured)).status,503);
});
test('body byte limit applies before JSON parsing including streamed requests',async()=>{
  const big='中'.repeat(90000);
  const r=new Request('https://test.invalid/api/screen',{method:'POST',headers:{'x-screen-token':'secret'},body:big});
  assert.equal((await worker.fetch(r,env())).status,413);
  const declared=new Request('https://test.invalid/api/screen',{method:'POST',headers:{'x-screen-token':'secret','Content-Length':'300000'},body:'{}'});
  assert.equal((await worker.fetch(declared,env())).status,413);
});
function complete(metadata,rows=[row()]){return {id:'resp_test_123',status:'completed',model:'test-model',metadata,usage:{input_tokens:100,output_tokens:200,total_tokens:300},output:[
  {id:'ws_1',type:'web_search_call',status:'completed',action:{type:'search',queries:['real query'],sources:[{url:'https://example.com/Project',title:'Project'}]}},
  {id:'ws_2',type:'web_search_call',status:'completed',action:{type:'open_page',url:'https://example.com/Project'}},
  {type:'message',content:[{type:'output_text',text:JSON.stringify({rows,coverage:{queries:['model-claimed-query'],limits:'部分州未覆盖',notes:'证据待复核'}}),annotations:[]}]}
]};}
async function withAPI(fn,handler){
  const original=globalThis.fetch,calls=[];let metadata;
  globalThis.fetch=async(url,options={})=>{
    const call={url:String(url),options,body:options.body?JSON.parse(options.body):null};calls.push(call);
    if(call.body?.metadata)metadata=call.body.metadata;
    return handler?handler(call,metadata,calls):Response.json(complete(metadata));
  };
  try{return await fn(calls);}finally{globalThis.fetch=original;}
}
test('actual search with no results returns a genuine zero-row report',async()=>withAPI(async()=>{
  const res=await worker.fetch(request(),env());assert.equal(res.status,200);const data=await res.json();assert.deepEqual(data.rows,[]);assert.deepEqual(data.coverage.sources,[]);
},(call,metadata)=>{const r=complete(metadata,[]);r.output=r.output.filter(x=>x.type!=='web_search_call'||x.action.type==='search');r.output[0].action.sources=[];return Response.json(r);}));
test('oversized model cell cannot break all Excel downloads',async()=>withAPI(async()=>{
  const data=await(await worker.fetch(request(),env())).json();assert.equal(data.rows.length,0);assert.ok(data.warnings.some(w=>w.includes('32767')));
},(call,metadata)=>{const r=row();r['公开事实与限制']='a'.repeat(32768);return Response.json(complete(metadata,[r]));}));
test('missing background ID is an error instead of an unrecoverable pending success',async()=>withAPI(async()=>{
  const res=await worker.fetch(request(),env());assert.equal(res.status,502);assert.ok((await res.json()).error.includes('编号'));
},()=>Response.json({status:'queued'})));
test('only OpenAI key and access token are required for configuration readiness',async()=>{
  const data=await(await worker.fetch(new Request('https://test.invalid/api/health'),env())).json();
  assert.equal(data.ready,true);assert.equal(data.search,'openai-web-search');assert.equal(data.background,true);
  assert.equal(JSON.stringify(data).includes('api-test-key'),false);
});
test('auth and missing OpenAI credentials fail before upstream calls',async()=>{
  assert.equal((await worker.fetch(request(cfg,'wrong'),env())).status,401);
  assert.equal((await worker.fetch(request(),{SCREEN_TOKEN:'secret'})).status,503);
  assert.equal((await worker.fetch(request(),{})).status,503);
});
for(const [label,body] of [
  ['null',null],['array',[]],['invalid tier',{...cfg,batch:'P4'}],['tier scope',{...cfg,tiers:['P2']}],
  ['NaN max',{...cfg,maxRows:'NaN'}],['decimal max',{...cfg,maxRows:1.5}],['bad states',{...cfg,states:['XX']}],
  ['nonarray states',{...cfg,states:'TX'}],['bad terms',{...cfg,extraTerms:[{}]}],['too many terms',{...cfg,extraTerms:['a','b','c','d','e']}],
  ['future cutoff',{...cfg,cutoff:'2099-01-01T00:00:00Z'}],['invalid cutoff',{...cfg,cutoff:'not-a-date'}],
  ['nonexistent day',{...cfg,cutoff:'2026-02-30T00:00:00Z'}],['empty Skill',{...cfg,skillInstructions:' '}],
  ['long Skill',{...cfg,skillInstructions:'a'.repeat(30001)}],['invalid response ID',{...cfg,responseId:'../../secret'}],
  ['cancel without ID',{...cfg,action:'cancel'}]
])test('request validation: '+label,async()=>assert.equal((await worker.fetch(request(body),env())).status,400));
test('server row cap cannot be overridden',async()=>assert.equal((await worker.fetch(request(),{...env(),AI_MAX_ROWS:'5'})).status,400));
test('lowering new-task row cap does not strand existing tasks',async()=>withAPI(async()=>{
  const first=await(await worker.fetch(request(),env())).json();
  const res=await worker.fetch(request({...cfg,responseId:first.responseId}),{...env(),AI_MAX_ROWS:'5'});
  assert.equal(res.status,200);
},(call,metadata,calls)=>Response.json(calls.length===1?{id:'resp_old_cap',status:'queued',metadata}:complete(metadata))));
test('Responses request actually contains edited Skill, cutoff, hosted search and strict 28-column schema',async()=>withAPI(async calls=>{
  const response=await worker.fetch(request(),env());assert.equal(response.status,200);const data=await response.json();
  assert.equal(calls.length,1);assert.equal(calls[0].url,'https://api.openai.com/v1/responses');
  const body=calls[0].body;assert.equal(body.background,true);assert.equal(body.tools[0].type,'web_search');
  assert.equal(body.tool_choice,'required');assert.ok(body.include.includes('web_search_call.action.sources'));
  assert.ok(body.input[0].content.includes(cfg.skillInstructions));assert.ok(body.input[1].content.includes(cfg.cutoff));
  assert.deepEqual(body.text.format.schema.properties.rows.items.required,fields);
  assert.equal(body.metadata.application,'usa-construction-list');assert.equal(body.metadata.run_hash.length,64);
  assert.deepEqual(Object.keys(data.rows[0]),fields);assert.equal(data.rows[0]['事实2'],'');
  assert.equal(data.config.evidenceVerified,false);assert.equal(data.config.sourceDocumentsRead,true);
  assert.deepEqual(data.coverage.queries,['real query']);assert.equal(data.coverage.queries.includes('model-claimed-query'),false);
}));
test('queued task polls original response without re-creating or recounting quota',async()=>{
  let quotaReads=0;
  await withAPI(async calls=>{
    const configured={...env(),SCREEN_KV:{get:async()=>{quotaReads++;return'0';},put:async()=>{}}};
    const first=await worker.fetch(request(),configured);assert.equal(first.status,202);const pending=await first.json();
    const second=await worker.fetch(request({...cfg,responseId:pending.responseId}),configured);assert.equal(second.status,200);
    assert.equal(calls.length,2);assert.equal(calls[1].options.method,'GET');assert.ok(calls[1].url.includes('include%5B%5D='));assert.equal(quotaReads,1);
  },(call,metadata,calls)=>Response.json(calls.length===1?{id:'resp_test_123',status:'queued',metadata}:complete(metadata)));
});
test('changed Skill cannot be attached to an existing background task',async()=>withAPI(async()=>{
  await worker.fetch(request(),env());
  const res=await worker.fetch(request({...cfg,skillInstructions:'different Skill',responseId:'resp_test_123'}),env());
  assert.equal(res.status,403);
},(call,metadata)=>Response.json({id:'resp_test_123',status:'in_progress',metadata})));
test('cancel checks task ownership and sends cancellation to OpenAI',async()=>withAPI(async calls=>{
  await worker.fetch(request(),env());
  const res=await worker.fetch(request({...cfg,responseId:'resp_test_123',action:'cancel'}),env());
  assert.equal((await res.json()).cancelled,true);assert.ok(calls[2].url.endsWith('/cancel'));
},(call,metadata)=>Response.json({id:'resp_test_123',status:call.url.endsWith('/cancel')?'cancelled':'in_progress',metadata})));
test('URL paths are case sensitive and invented facts or missing identity are removed',async()=>withAPI(async()=>{
  const data=await(await worker.fetch(request(),env())).json();assert.equal(data.rows.length,0);
},(call,metadata)=>{const a=row(),b=row();a['事实1']='https://example.com/project';a['事实2']='';b['美国主体或项目']='';return Response.json(complete(metadata,[a,b]));}));
test('contact fields need tool-returned evidence; duplicate projects collapse',async()=>withAPI(async()=>{
  const data=await(await worker.fetch(request(),env())).json();assert.equal(data.rows.length,1);
  assert.equal(data.rows[0]['公开姓名'],'');assert.equal(data.rows[0]['公开邮箱'],'');assert.equal(data.meta[0].crossChecked,false);
  assert.equal(data.rows[0]['资料整理日'],new Date().toISOString().slice(0,10));
},(call,metadata)=>{const r={...row(),'公开姓名':'Unsupported','公开邮箱':'guess@example.com','联络依据1':'https://unseen.invalid'};return Response.json(complete(metadata,[r,r]));}));
test('completed response without real search calls is rejected',async()=>withAPI(async()=>{
  const res=await worker.fetch(request(),env());assert.equal(res.status,502);assert.equal((await res.json()).restartRequired,true);
},(call,metadata)=>{const r=complete(metadata);r.output=r.output.filter(i=>i.type==='message');return Response.json(r);}));
test('no tool source URLs or citations cannot pass a plain JSON URL off as evidence',async()=>withAPI(async()=>{
  assert.equal((await worker.fetch(request(),env())).status,502);
},(call,metadata)=>{const r=complete(metadata);r.output.splice(1,1);r.output[0].action.sources=[];return Response.json(r);}));
test('citation annotations are accepted as traceable source metadata',async()=>withAPI(async()=>{
  assert.equal((await worker.fetch(request(),env())).status,200);
},(call,metadata)=>{const r=complete(metadata);r.output.splice(1,1);r.output[0].action.sources=[];r.output[1].content[0].annotations=[{type:'url_citation',url:'https://example.com/Project',title:'Project'}];return Response.json(r);}));
test('incomplete output is explicit and can be restarted with a smaller batch',async()=>withAPI(async()=>{
  const res=await worker.fetch(request(),env());assert.equal(res.status,502);assert.equal((await res.json()).restartRequired,true);
},(call,metadata)=>Response.json({id:'resp_test_123',status:'incomplete',metadata})));
test('malformed model JSON is a failed batch instead of a successful empty report',async()=>withAPI(async()=>{
  const res=await worker.fetch(request(),env());assert.equal(res.status,502);assert.equal((await res.json()).restartRequired,true);
},(call,metadata)=>{const r=complete(metadata);r.output[2].content[0].text='broken';return Response.json(r);}));
test('API quota and credential errors do not echo upstream secrets',async()=>{
  for(const status of [401,429])await withAPI(async()=>{
    const res=await worker.fetch(request(),env());const text=await res.text();assert.equal(res.status,status===429?429:502);assert.equal(text.includes('api-test-key'),false);
  },()=>new Response('api-test-key',{status}));
});
test('KV unavailable is a JSON error',async()=>{
  const res=await worker.fetch(request(),{...env(),SCREEN_KV:{get:async()=>{throw new Error('storage unavailable');}}});assert.equal(res.status,502);assert.ok((await res.json()).error);
});
test('static assets retain security headers',async()=>{
  const res=await worker.fetch(new Request('https://test.invalid/'),{ASSETS:{fetch:async()=>new Response('html')}});
  assert.equal(await res.text(),'html');assert.equal(res.headers.get('X-Content-Type-Options'),'nosniff');
});
test('OpenAI parameter error preserves safe code, parameter and request ID',async()=>withAPI(async()=>{
  const res=await worker.fetch(request(),env()),data=await res.json();
  assert.equal(res.status,502);assert.ok(data.error.includes('HTTP 400'));assert.ok(data.error.includes('text.format'));
  assert.ok(data.error.includes('unsupported with this model'));assert.equal(data.diagnostics.code,'unsupported_value');assert.equal(data.diagnostics.requestId,'req_diagnostic_123');
},()=>Response.json({error:{code:'unsupported_value',param:'text.format',message:'The parameter is unsupported with this model.'}},{status:400,headers:{'x-request-id':'req_diagnostic_123'}})));
test('model access and API balance failures have distinct actionable descriptions',async()=>{
  for(const [status,code,expected]of [[404,'model_not_found','OPENAI_MODEL'],[429,'insufficient_quota','余额']])await withAPI(async()=>{
    const data=await(await worker.fetch(request(),env())).json();assert.ok(data.error.includes(expected));assert.equal(data.diagnostics.code,code);
  },()=>Response.json({error:{code,message:'test'}},{status}));
});
test('error fields and thrown transport errors redact the configured API key',async()=>{
  await withAPI(async()=>{
    const text=await(await worker.fetch(request(),env())).text();assert.equal(text.includes('api-test-key'),false);assert.equal(text.includes('sk-proj-sensitive123456'),false);assert.ok(text.includes('已隐藏'));
  },()=>Response.json({error:{message:'Incorrect api-test-key / sk-proj-sensitive123456',code:'api-test-key',param:'api-test-key'}},{status:401}));
  await withAPI(async()=>{
    const text=await(await worker.fetch(request(),env())).text();assert.equal(text.includes('api-test-key'),false);
  },()=>{throw new Error('Header included api-test-key');});
});
test('failed background task exposes the reported cause and allows restart',async()=>withAPI(async()=>{
  const data=await(await worker.fetch(request(),env())).json();assert.ok(data.error.includes('server_error'));assert.ok(data.error.includes('service unavailable'));assert.equal(data.restartRequired,true);
},(call,metadata)=>Response.json({id:'resp_test_123',status:'failed',metadata,error:{code:'server_error',message:'service unavailable'}})));
