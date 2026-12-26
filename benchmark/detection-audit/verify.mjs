import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { contained, digest, readJson, repo, sha } from '../detection-v3/custody.mjs';

const audit=join(repo,'build/v3-blind1-audit');
assert.equal(realpathSync(audit),audit);
const seal=readJson(join(audit,'bundle-sha256.json'));
const files=readdirSync(audit,{recursive:true,withFileTypes:true}).filter(e=>!e.isDirectory());
assert(files.every(e=>e.isFile()),'audit bundle contains a link or special file');
const names=files.map(e=>relative(audit,join(e.parentPath,e.name))).filter(name=>name!=='bundle-sha256.json').sort();
assert.deepEqual(names,Object.keys(seal).sort(),'audit bundle inventory changed');
let links=0;
for(const name of names){
  const path=join(audit,name),data=readFileSync(path);
  assert.equal(digest(data),seal[name],name);
  if(!name.endsWith('.html'))continue;
  for(const match of data.toString().matchAll(/\b(?:href|src)="([^"#]+)(?:#[^"]*)?"/gu)){
    const ref=decodeURIComponent(match[1].replaceAll('&amp;','&'));
    const target=resolve(dirname(path),ref);
    assert(contained(audit,target)&&names.includes(relative(audit,target)),`broken or external link ${name}: ${ref}`);
    links++;
  }
}
const dir=join(repo,'benchmark/detection-audit');
const run=(file,...args)=>execFileSync(process.execPath,[join(dir,file),...args],{cwd:repo,encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});
const frozen=run('blind-run.mjs','smoke');
const report=readJson(join(audit,'summary.json'));
assert(sha(report.assessSha));
assert.equal(digest(readFileSync(join(audit,'reference-review.json'))),report.assessSha);
const replay=JSON.parse(run('blind-evidence.mjs','replay',report.assessSha));
assert.deepEqual(replay,report);
run('dev30-sample.mjs','recompute');
run('dev30-report.mjs','recompute');
const dev=readJson(join(audit,'dev30/audited-summary.json'));
assert.equal(digest(readFileSync(join(audit,'dev30/audited-summary.json'))),digest(readFileSync(join(repo,'build/v3-dev30-audit/audited-summary.json'))));
const pair=Object.fromEntries(Object.entries(replay.geos).map(([name,summary])=>[name,Object.values(summary.thresholds).map(s=>s.recall.pair.hits)]));
console.log(JSON.stringify({frozen:frozen.trim(),files:names.length,localLinks:links,blind:{papers:report.papers,pages:report.pages,
  targets:report.scope.targets,pair},dev30:{frame:dev.frame,pages:dev.pages,targets:dev.targetObjects,misses:dev.missedObjects,
  falseRecords:dev.falseRecords,substantiveDefects:dev.substantiveDefectEvents}}));
