import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..');
test('build clears stale output and references immutable content-addressed JS and CSS',()=>{
  mkdirSync(path.join(root,'dist'),{recursive:true});writeFileSync(path.join(root,'dist','stale-test.txt'),'old');
  execFileSync(process.execPath,['scripts/build.mjs'],{cwd:root,stdio:'pipe'});
  assert.equal(existsSync(path.join(root,'dist','stale-test.txt')),false);
  for(const file of ['index.html','full.html']){
    const html=readFileSync(path.join(root,'dist',file),'utf8');
    const links=[...html.matchAll(/(?:src|href)="(immutable\/[^"\s]+)"/g)];assert.ok(links.length>=3);
    for(const [,url]of links){
      const data=readFileSync(path.join(root,'dist',url));assert.ok(url.includes(createHash('sha256').update(data).digest('hex').slice(0,16)));
    }
    assert.equal(/(?:src|href)="assets\//.test(html),false);
  }
  assert.equal(readFileSync(path.join(root,'dist','.assetsignore'),'utf8').trim(),'_worker.js\ntask-store.js');
  assert.equal(existsSync(path.join(root,'dist','.dev.vars')),false);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root,'wrangler.jsonc'))).assets.run_worker_first,['/api/*']);
});
