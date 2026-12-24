import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {previewLinks,readCitedDoc} from '../src/channels/feishu/cited-docs.mjs';
import {alienBuddyCard} from '../src/channels/feishu/alien-buddy.mjs';
import {webText,sideLink} from '../src/channels/feishu/web-links.mjs';
test('native Feishu document next to Chinese parentheses remains a single navigable URL on repeated rendering',()=>{
  const url='https://example.feishu.cn/docx/abc123';
  for(const raw of [url,'<'+url+'>']){
    const text='[总控怎么管子 agent 和市场]('+raw+')（12-18 写的）';
    const expected='[总控怎么管子 agent 和市场]('+sideLink(url)+')（12-18 写的）';
    assert.equal(webText(text,'feishu',true),expected);assert.equal(webText(expected,'feishu',true),expected);
  }
});
test('cited workspace Markdown opens via Feishu webview; does not expose arbitrary paths',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'alien-docs-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'docs'));await writeFile(join(dir,'docs/a.md'),'# design');await symlink('/etc/hosts',join(dir,'docs/b.md'));
  const record={answer:'[A](<docs/a.md>) [B](docs/b.md)',detailUrl:'http://127.0.0.1:1234/alien-buddy/conversation?bot=b&round=r#current'};
  assert.match(previewLinks(record.answer,record),/doc=0/);
  const card=alienBuddyCard(record);assert.match(JSON.stringify(card),/sidebar-semi/);
  assert.equal((await readCitedDoc(record,'0',dir)).body,'# design');
  assert.equal(await readCitedDoc(record,'1',dir),null);assert.equal(await readCitedDoc(record,'..',dir),null);
});
