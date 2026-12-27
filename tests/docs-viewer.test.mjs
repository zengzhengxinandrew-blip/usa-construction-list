import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
function harness(){
  const ids=[...read('full.html').matchAll(/id="([^"]+)"/g)].map(m=>m[1]),alerts=[];
  const element=()=>({value:'',innerHTML:'',dataset:{},events:{},classList:{add(){},remove(){}},scrollIntoView(){},insertAdjacentHTML(){},addEventListener(k,f){(this.events[k]||=[]).push(f);}});
  const elements=Object.fromEntries(ids.map(id=>[id,element()])),fallback=element();
  const document={querySelector:s=>elements[s.slice(1)]||fallback,querySelectorAll:()=>[],getElementById:id=>elements[id],addEventListener(){}};
  const context=vm.createContext({document,URL,location:{hash:''},alert:m=>alerts.push(m),console});context.window=context;context.addEventListener=()=>{};context.scrollTo=()=>{};
  vm.runInContext(read('assets/bundle.js'),context);vm.runInContext(read('assets/app.js'),context);
  return {context,elements,alerts,bridge:context.ScreenBridge};
}
test('Markdown links allow web URLs and never turn code or blocked schemes into active links',()=>{
  const h=harness(),render=h.bridge._test.renderMarkdown;
  const html=render('[click](javascript:alert) [ok](https://example.com?a=1&b=2) `https://code.invalid`');
  assert.equal(html.includes('href="javascript:'),false);assert.ok(html.includes('href="https://example.com?a=1&amp;b=2"'));
  assert.ok(html.includes('<code>https://code.invalid</code>'));assert.equal((html.match(/<a /g)||[]).length,1);
});
test('field filter repaint does not accumulate event handlers',()=>{
  const h=harness(),el=h.elements['field-chips'];
  for(let i=0;i<20;i++)el.events.click[0]({target:{closest:()=>({dataset:{g:''}})}});
  assert.equal(el.events.click.length,1);assert.equal(h.elements['field-search'].events.input.length,1);
});
test('CSV viewer offers all tiers and counts arbitrary group names correctly',()=>{
  const h=harness(),fields=h.context.SPEC.fields.map(f=>f.n);
  h.bridge.setRows(['__proto__','constructor'].map((name,i)=>fields.map(f=>f==='集团'?name:f==='层级'?'P'+i:f==='状态'?'存量':'')));
  assert.ok(h.elements['f-tier'].innerHTML.startsWith('<option value="">全部</option>'));assert.equal(h.bridge.getStats().groups,2);
});
test('CSV quoted newlines round trip and malformed quoted input is rejected',()=>{
  const h=harness(),parse=h.bridge._test.parseCSV;
  assert.deepEqual(JSON.parse(JSON.stringify(parse('\uFEFFa,b\r\n"line1\nline2","quote""value"\r\n'))),[['a','b'],['line1\nline2','quote"value']]);
  assert.throws(()=>parse('a,b\n"unclosed'),/引号/);
});
