import {mkdir,readFile,writeFile,cp,rm,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import vm from 'node:vm';
const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'dist');
if(path.dirname(out)!==root||path.basename(out)!=='dist')throw new Error('Unsafe build output path');
await rm(out,{recursive:true,force:true});
await mkdir(out,{recursive:true});
// Workers runs the root entrypoint; never expose the Pages entrypoint as an asset.
await writeFile(path.join(out,'.assetsignore'),'_worker.js\ntask-store.js\n');
// Only this allowlist is published. Tests, tooling and local credentials stay out.
for(const file of ['index.html','full.html','_worker.js','task-store.js','_headers','assets','data','sample'])
  await cp(path.join(root,file),path.join(out,file),{recursive:true});
const spec=JSON.parse(await readFile(path.join(root,'data/spec.json'),'utf8'));
const skill=await readFile(path.join(root,'data/SKILL.md'),'utf8');
await writeFile(path.join(out,'assets/bundle.js'),'/* generated from data/spec.json and data/SKILL.md */\nwindow.SPEC='+JSON.stringify(spec)+';\nwindow.SKILL_MD='+JSON.stringify(skill)+';\n');
const context=vm.createContext({TextEncoder,Uint8Array,Uint32Array,DataView,SPEC:spec,SKILL_MD:skill});
context.window=context;
vm.runInContext(await readFile(path.join(root,'assets/reports.js'),'utf8'),context);
const archive=context.ReportFiles.zip([
  {name:'SKILL.md',data:skill},
  {name:'README.md',data:await readFile(path.join(root,'data/README.md'),'utf8')},
  {name:'ledger-header.csv',data:'\uFEFF'+spec.csvHeader+'\r\n'}
]);
await writeFile(path.join(out,'us-construction-list-skill.zip'),archive);
// Content-addressed assets keep long caches safe across deployments. Retain
// original paths as revalidated compatibility URLs for previously loaded HTML.
await mkdir(path.join(out,'immutable'),{recursive:true});
const urls=new Map();
for(const name of await readdir(path.join(out,'assets'))){
  if(!/\.(?:js|css)$/.test(name))continue;
  const data=await readFile(path.join(out,'assets',name));
  const hash=createHash('sha256').update(data).digest('hex').slice(0,16);
  const ext=path.extname(name),target=name.slice(0,-ext.length)+'.'+hash+ext;
  await writeFile(path.join(out,'immutable',target),data);urls.set('assets/'+name,'immutable/'+target);
}
for(const file of ['index.html','full.html']){
  const html=await readFile(path.join(out,file),'utf8');
  await writeFile(path.join(out,file),html.replace(/(?:src|href)="(assets\/[^"\s]+)"/g,(match,url)=>match.replace(url,urls.get(url)||url)));
}
console.log('Built deployable site in dist/ (no dependencies).');
