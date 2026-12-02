'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const {importedInlineFile, replaceInlineURL} = require('../src/selfmedia/zhihu-publisher');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
test('saved legacy cover and inline bytes bind separately without changing source text', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aigeo-saved-bjh-'));
  t.after(() => fs.rmSync(folder, {recursive: true, force: true}));
  const cover = path.join(folder, 'cover.png'), inline = path.join(folder, 'inline.png');
  fs.writeFileSync(cover, 'saved-cover'); fs.writeFileSync(inline, 'saved-inline');
  const content = '保存的原文\n', article = {content, imagePaths: [cover, inline]};
  const job = {payload: {platform: 'baijiahao', source_article_id: 1501, source_content_sha256: sha(content),
    saved_article_media: {source_article_id: 1501, body_sha256: sha(content), cover_sha256: sha('saved-cover'), inline_sha256: sha('saved-inline')}}};
  const file = importedInlineFile(job, article);
  assert.equal(file.path, inline);
  const mapped = replaceInlineURL(content, file, 'https://pic.rmb.bdstatic.com/bjh/image.png');
  assert.ok(mapped.startsWith(content));
  assert.equal(article.content, content);
  fs.writeFileSync(inline, 'foreign-image');
  assert.throws(() => importedInlineFile(job, article), /原图字节不符/);
  job.payload.platform = 'csdn';
  assert.equal(importedInlineFile(job, article), null);
});
