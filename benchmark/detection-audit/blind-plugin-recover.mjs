import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { blindDocuments, work } from './blind-run.mjs';
import { digest, fileHash, readJson, repo, treeHash, writeJson } from '../detection-v3/custody.mjs';

// Recovery is valid only before a plugin command, after a transport/UI failure.
const protocol=readJson(join(work,'protocol.json'));
const {fp}=protocol;
assert.equal(treeHash(join(repo,'src')),fp.source);
assert.equal(treeHash(join(repo,'dist')),fp.dist);
assert.equal(await fileHash(fp.model.path),fp.model.sha256);
const docs=await blindDocuments();
const arm=join(work,'plugin');
const kept=join(work,'plugin-import-abort');
assert(!existsSync(kept),'a recovery already exists');
const failed=readJson(join(arm,'failure.json'));
assert(failed.message.includes('this.collectionTreeRow is undefined'));
assert.equal(readFileSync(join(arm,'exit.status'),'utf8').trim(),'1');
assert(!existsSync(join(arm,'first.start.json')) && !existsSync(join(arm,'first.trace.json')) && !existsSync(join(arm,'outputs')),
  'do not retry any blind batch after a model invocation');
assert.deepEqual(readJson(join(arm,'imports.json')).documents.map(r=>[r.id,r.sha256,r.page_count]),docs.map(d=>[d.id,d.sha256,d.page_count]));
const xpi=join(repo,'build/zotero-figure/instrument/zotero-figure-v1.0.9-trace.xpi');
assert.equal(await fileHash(xpi),fp.plugin);
const source=join(work,'runner'),generated=join(work,'runner-recovery');
const allow=await fileHash(join(work,'inputs.local.json'));
assert.equal(readJson(join(arm,'seal.json')).sha256.input,allow);
mkdirSync(generated,{mode:0o700});
for (const name of ['inside.sh','manifest.json','offline-filter.c','user.js','run.sh']) copyFileSync(join(source,name),join(generated,name));
const name='bootstrap.js';
const old=readFileSync(join(source,name),'utf8');
const hook='  await pane.itemsView.selectItems(itemIDs);';
assert.equal(old.split(hook).length,2);
const modified=old.replace(hook,`  if (!pane.itemsView.collectionTreeRow?.isLibrary() || pane.getSelectedLibraryID() !== libraryID) {
    if (await pane.collectionsView.selectLibrary(libraryID) === false) throw new Error('Cannot select local library');
    await pane.onCollectionSelected();
  }
  await until(win, () => pane.itemsView.collectionTreeRow?.isLibrary() &&
    itemIDs.every(id => pane.itemsView._rowMap?.[id] !== undefined), 'All imported item rows did not materialize', 90);
  await pane.selectItems(itemIDs, { inLibraryRoot: true });`);
writeFileSync(join(generated,name),modified,{mode:0o600,flag:'wx'});
execFileSync(process.execPath,['--check',join(generated,name)]);
const driver=join(generated,'run.sh');
execFileSync('/usr/bin/bash',['-n',driver]);
writeJson(join(work,'plugin-recovery.local.json'),{reason:'First fresh profile did not initialize the selected item tree before shipping a selection. No first.start, trace or model invocation occurred.',
  failedRecordsSha:await fileHash(join(arm,'records.sha256')),before:digest(old),after:digest(modified),input:allow,package:fp.plugin});
renameSync(arm,kept);
const id='blind1-v3-fidelity-first-recovery';
const seal=execFileSync('/usr/bin/bash',[driver,'seal',id,xpi],{encoding:'utf8',timeout:120000}).split(/\s+/u)[0];
assert.match(seal,/^[a-f0-9]{64}$/u);
const res=spawnSync('/usr/bin/bash',[driver,'formal',id,xpi,seal],{stdio:'inherit',timeout:3900000});
assert.ifError(res.error);
assert.equal(res.status,0,'plugin observation terminal failed');
console.log(JSON.stringify({arm:'plugin',papers:docs.length,runnerSeal:seal,records:await fileHash(join(arm,'records.sha256'))}));
