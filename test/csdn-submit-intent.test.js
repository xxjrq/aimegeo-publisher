const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');
const {createPublicationObserver} = require('../src/selfmedia/publication-observer');
const {__test} = require('../src/publish-service');
const {readCsdnPublicationOutcome, csdnDailyLimitResult} = require('../src/selfmedia/csdn-publication-outcome');

test('CSDN editor identity uses its current cookie, owned profile link and loaded avatar without waiting on a remote profile API',async()=>{
 let calls=0;const page={bridgeCommand:async(action,args)=>{calls++;assert.equal(action,'evaluate');assert.equal(args.world,'MAIN');assert.equal(args.code.includes('fetch('),false);return{origin:'https://editor.csdn.net',username:'owned',profile:true,avatar:true}},evaluateFunction:async()=>{throw Error('legacy CDP identity must not run')}};
 const r=await __test.assertCsdnNativeEditorIdentity(page,'owned');assert.equal(r.platform_user_id,'owned');assert.equal(calls,1);
 for(const changed of [{username:'foreign'},{profile:false},{avatar:false},{origin:'https://blog.csdn.net'}])await assert.rejects(__test.assertCsdnNativeEditorIdentity({bridgeCommand:async()=>({origin:'https://editor.csdn.net',username:'owned',profile:true,avatar:true,...changed})},'owned'),/账号与绑定账号不符/);
});

// Execute the production caller and submission function together. The native
// editor/modal boundary is isolated; no external browser or account is touched.
function publicationFixture({failPreparation = false, landing = null, beforeOutcome = null, finalError = 'Browser connection closed after final click', abortAfterClick = false, blockedGate = false, seriesImageState = null, payloadOverride = null, expectationBuilder = null, realCleanup = false, imageAssets = [], restoreImportedTitle = false} = {}) {
  const events = [];
  const prepareForces = [];
  const prepareSummaries = [];
  let evaluations = 0;
  let finalClicked = false;
  const page = {
    close: async () => events.push('close-editor-control'),
    screenshot: async () => {},
    evaluateFunction: async (fn, ...args) => {
      if (finalClicked) {events.push('read-only-result');return landing;}
      if (fn === readCsdnPublicationOutcome) return beforeOutcome;
      if(fn.toString().includes('HTMLInputElement.prototype'))return {changed:restoreImportedTitle,title:args[0]};
      if(fn.toString().includes('buttons[0].click()')){events.push('open-modal');return true;}
      return ++evaluations === 1 ? {ok: true, x: 10, y: 20} : {found: true, button: !blockedGate, x: 30, y: 40, reason: '标签浮层仍然打开'};
    },
    click: async (x) => {events.push(x === 10 ? 'open-modal' : 'final-click');
      if (x === 30) {finalClicked = true;if (abortAfterClick) page.abortSignal = {aborted: true};if (finalError) throw new Error(finalError);}}
  };
  const context = vm.createContext({isPublicationRehearsal:require('../src/selfmedia/publication-rehearsal').isPublicationRehearsal,path, crypto, createPublicationObserver, readCsdnPublicationOutcome, csdnDailyLimitResult, fs: {existsSync: () => false,writeFileSync: (filename,bytes)=>{assert.equal(path.basename(filename),'csdn-imported-title-restored.json');assert.equal(JSON.parse(bytes).title,'真实文章');events.push('title-restored');}}, console: {log: () => {}},
    normalizeSelfMediaPlatform: v => v, normalizePlatformTitle: v => v,
    SELF_MEDIA_TARGETS: {csdn: {url: 'https://editor.csdn.net/md/'}},
    resolveCsdnUpdateTarget: () => null, getEnvironmentControl: async () => ({http: 'controlled'}),
    firstNonEmpty: (...values) => values.map(value => String(value || '').trim()).find(Boolean) || '', collectSelfMediaImageSources: () => [],
    summarizeImageUpload: () => '',
    ensureEvidenceDir: () => '/isolated-evidence', ensureArticleImageAssets: async () => [],
    openPage: async () => ({id: 1}), connectTargetPage: async () => page,
    sleep: async () => {}, assertPublisherIdentity: async () => ({}),
    fillCsdnEditor: async () => ({ok: true, formatOk: true}), isDryRunPayload: () => false,
    buildCsdnBodyImageExpectation: expectationBuilder || (() => seriesImageState ? {source_url: 'https://raw.githubusercontent.com/project/logo.png'} : null),
    normalizeCsdnMarkdown: value => value,
    captureCsdnMarkdownState: async () => {events.push('body-image-readback');return seriesImageState;},
    waitCsdnEditorReady: async () => {}, cleanupPublishingControl: async (current, _control, job) => {
      events.push('cleanup');
      if (realCleanup) await __test.cleanupPublishingControl(current, {http: 'easy-webbridge://control/test'}, job,
        async () => events.push('close-editor-session'));
    },
    reconnectTargetPage: async () => {events.push('read-only-reconnect');return page;},
    buildCsdnArticleURL: id => `https://blog.csdn.net/author/article/details/${id}`,
    prepareCsdnPublishModal: async (_page, _title, _cover, _tags, force, _statement, summary) => {events.push('prepare-modal');prepareForces.push(force);prepareSummaries.push(summary);
      if (failPreparation) throw new Error('Browser connection closed during modal preparation');
      return {cover: {ok: true, src: 'https://i-blog.csdnimg.cn/native-cover.png'},tags:{ok:true,tags:['文章发布','公开核验']}};}
  });
  context.locateCsdnPublishConfirm = vm.runInContext(`(${__test.locateCsdnPublishConfirm.toString()})`, context);
  context.restoreCsdnImportedTitle = __test.restoreCsdnImportedTitle;
  context.submitCsdn = vm.runInContext(`(${__test.submitCsdn.toString()})`, context);
  const publish = vm.runInContext(`(${__test.publishSelfMediaArticle.toString()})`, context);
  context.ensureArticleImageAssets = async () => imageAssets;
  return {events, prepareForces, prepareSummaries, publish: () => publish({id: 1, module_key: 'publish.self_tasks',
    payload: {platform: 'csdn', article_title: '真实文章', content_markdown: '真实正文', ...payloadOverride},
    beforeSubmit: async () => events.push('submission-intent')})};
}

test('CSDN modal preparation failure records no final submission intent and reaches cleanup', async () => {
  const fixture = publicationFixture({failPreparation: true});
  await assert.rejects(fixture.publish(), /modal preparation/);
  assert.deepEqual(fixture.events, ['open-modal', 'prepare-modal', 'cleanup']);
});
test('a restored imported filename is recorded before the single formal submission',async()=>{
  const fixture=publicationFixture({restoreImportedTitle:true,landing:{url:'https://mp.csdn.net/mp_blog/creation/success/170800001',text:'发布成功'},finalError:null});
  await fixture.publish();
  assert.equal(fixture.events.filter(x=>x==='title-restored').length,1);
  assert.equal(fixture.events.filter(x=>x==='submission-intent').length,1);
  assert.ok(fixture.events.indexOf('title-restored')<fixture.events.indexOf('submission-intent'));
});

test('CSDN final call without an explicit receipt is unknown and preserves the page without a user challenge', async () => {
  const fixture = publicationFixture({finalError: null, realCleanup: true,
    landing: {url: 'https://editor.csdn.net/md/?articleId=123', containsSuccess: false}});
  const result = await fixture.publish();
  assert.equal(result.success, false);
  assert.equal(result.status, 'submission_unknown');
  assert.equal(result.submit_count, 1);
  assert.equal(result.submission_uncertain, true);
  assert.equal(result.no_resubmit, true);
  assert.equal(result.requires_user_action, false);
  const {classifyDispatchedPublication} = require('../src/selfmedia-publication-policy');
  assert.equal(classifyDispatchedPublication(result, true), 'submission_unknown');
  assert.equal(fixture.events.filter(event => event === 'final-click').length, 1);
  assert.equal(fixture.events.includes('close-editor-session'), false);
  assert.equal(fixture.events.includes('close-editor-control'), false);
});

test('explicit native quota before or after final submission never becomes unknown or a user challenge', async () => {
  const quota = {url:'https://editor.csdn.net/md/',editor_title:'真实文章',native_messages:['今日发文额度已用完']};
  const before = publicationFixture({beforeOutcome:quota,finalError:null});
  const beforeResult = await before.publish();
  assert.equal(beforeResult.submit_count,0);
  assert.equal(before.events.includes('submission-intent'),false);
  const after = publicationFixture({landing:quota,finalError:null});
  const afterResult = await after.publish();
  assert.equal(afterResult.submit_count,1);
  assert.equal(afterResult.status,'failed');
  assert.equal(afterResult.submission_uncertain,false);
  assert.equal(afterResult.native_rejection.reason,'daily_publish_limit');
  assert.equal(after.events.filter(event=>event==='final-click').length,1);
});

test('failed or unknown CSDN submission preserves its owned dirty editor instead of triggering leave-page cleanup', async () => {
  for (const settings of [{failPreparation: true}, {}]) {
    const fixture = publicationFixture({...settings, realCleanup: true});
    await assert.rejects(fixture.publish());
    assert.equal(fixture.events.includes('cleanup'), true);
    assert.equal(fixture.events.includes('close-editor-control'), false);
    assert.equal(fixture.events.includes('close-editor-session'), false);
    assert.ok(fixture.events.filter(event => event === 'final-click').length <= 1);
  }
});

test('confirmed CSDN submission still closes only its own editor control and session', async () => {
  const fixture = publicationFixture({realCleanup: true,
    landing: {url: 'https://mp.csdn.net/mp_blog/creation/success/123?articleId=123', hasArticleId: true}});
  const result = await fixture.publish();
  assert.equal(result.success, true);
  assert.deepEqual(fixture.events.slice(-3), ['cleanup', 'close-editor-control', 'close-editor-session']);
  assert.equal(fixture.events.filter(event => event === 'final-click').length, 1);
});

test('a generic official-logo article uses its reviewed cover instead of accepting the body-logo suggestion', async () => {
  const fixture = publicationFixture({imageAssets: [{path: '/reviewed-cover.png'}],
    payloadOverride: {production_contract: {version: 'official-logo-v1'}},
    landing: {url: 'https://mp.csdn.net/mp_blog/creation/success/123?articleId=123', hasArticleId: true}});
  assert.equal((await fixture.publish()).success, true);
  assert.deepEqual(fixture.prepareForces, [true]);
});

test('CSDN records one intent immediately before final click and preserves unknown-result boundary', async () => {
  const fixture = publicationFixture();
  await assert.rejects(fixture.publish(), error => /after final click/.test(error.message) && error.publicationStage === 'csdn_final_click');
  assert.equal(fixture.events.filter(event => event === 'final-click').length, 1);
  assert.deepEqual(fixture.events.slice(0, 4), ['open-modal', 'prepare-modal', 'submission-intent', 'final-click']);
  assert.ok(fixture.events.includes('read-only-result'));
  assert.equal(fixture.events.at(-1), 'cleanup');
});

test('navigation during the one final click still observes the resulting native URL without resubmitting', async () => {
  const fixture = publicationFixture({finalError: 'Execution context was destroyed during navigation',
    landing: {url: 'https://mp.csdn.net/mp_blog/creation/success/123?articleId=123', hasArticleId: true}});
  const result = await fixture.publish();
  assert.equal(result.platform_article_id, '123');
  assert.equal(result.publishURL, 'https://blog.csdn.net/author/article/details/123');
  assert.equal(result.native_tags_verified,true);
  assert.deepEqual(Array.from(result.native_tags_verification.tags),['文章发布','公开核验']);
  assert.deepEqual(fixture.events, ['open-modal', 'prepare-modal', 'submission-intent', 'final-click', 'read-only-result', 'cleanup']);
});

test('cancellation or a non-navigation click failure stops immediately and never recovers by submitting again', async () => {
  for (const settings of [{abortAfterClick: true}, {finalError: 'Forbidden command'}]) {
    const fixture = publicationFixture(settings);
    await assert.rejects(fixture.publish());
    assert.deepEqual(fixture.events, ['open-modal', 'prepare-modal', 'submission-intent', 'final-click', 'cleanup']);
  }
});

test('an autosaved editor articleId or unrelated URL cannot clear an unknown final-click result', async () => {
  for (const url of ['https://editor.csdn.net/md/?articleId=123', 'https://example.test/?articleId=123']) {
    const fixture = publicationFixture({landing:{url,hasArticleId:true}});
    await assert.rejects(fixture.publish(), error => error.publicationStage === 'csdn_final_click');
    assert.equal(fixture.events.filter(event => event === 'final-click').length, 1);
    assert.equal(fixture.events.at(-1),'cleanup');
  }
});

test('blocked native control stops before intent without substitute clicks', async () => {
  const fixture = publicationFixture({blockedGate: true});
  await assert.rejects(fixture.publish(), /原生门禁/);
  assert.deepEqual(fixture.events, ['open-modal', 'prepare-modal', 'cleanup']);
});

test('a series image disappearing after import blocks the final intent with structured native evidence', async () => {
  const proof = {verified: false, reason: 'image_not_loaded'};
  const fixture = publicationFixture({seriesImageState: {ok: false, bodyMatched: true,
    body_image_evidence: proof, message: 'CSDN 正文官方图未通过原生回读'}});
  const result = await fixture.publish();
  assert.equal(result.success, false);assert.deepEqual(result.body_image_evidence, proof);
  assert.deepEqual(fixture.events, ['open-modal', 'prepare-modal', 'body-image-readback', 'cleanup']);
});

test('a verified series image is checked again before the one intent and retained across a navigation result', async () => {
  const proof = {verified: true, reason: 'verified'};
  const fixture = publicationFixture({seriesImageState: {ok: true, body_image_evidence: proof},
    finalError: 'Execution context was destroyed during navigation',
    landing: {url: 'https://mp.csdn.net/mp_blog/creation/success/123?articleId=123', hasArticleId: true}});
  const result = await fixture.publish();
  assert.deepEqual(result.body_image_evidence, proof);
  assert.deepEqual(fixture.events, ['open-modal', 'prepare-modal', 'body-image-readback', 'submission-intent', 'final-click', 'read-only-result', 'cleanup']);
  const interrupted = publicationFixture({seriesImageState: {ok: true, body_image_evidence: proof}});
  await assert.rejects(interrupted.publish(), error => error.body_image_evidence === proof && error.publicationStage === 'csdn_final_click');
  assert.equal(interrupted.events.filter(event => event === 'final-click').length, 1);
});

test('the series publication caller preserves the saved trailing newline for the strict body-hash gate', async () => {
  const source = 'https://raw.githubusercontent.com/xxjrq/selfmedia-interview-question-pack-cn/691cbb5e424c2cd2075728f2ce7e88e161bd4bde/icon-512.png';
  const body = `# 原文\n\n![官方Logo](${source})\n`;
  const sha = text => crypto.createHash('sha256').update(text).digest('hex');
  const payload = {source_article_id: 1673, content_markdown: body, production_contract: {version: 'geo100-v1',
    source_article_id: 1673, project_slug: 'selfmedia-interview-question-pack-cn', source_head: '691cbb5e424c2cd2075728f2ce7e88e161bd4bde',
    body_sha256: sha(body), logo_sha256: 'a'.repeat(64)},
    image_assets: [{role: 'cover'}, {role: 'official_project_logo', source, sha256: 'a'.repeat(64)}]};
  let observedContent;
  const fixture = publicationFixture({payloadOverride: payload,
    expectationBuilder: (p, content) => {observedContent = content;return __test.buildCsdnBodyImageExpectation(p, content);},
    seriesImageState: {ok: false, body_image_evidence: {verified: false, reason: 'image_missing'}}});
  const result = await fixture.publish();
  assert.equal(observedContent, body);assert.equal(sha(observedContent), payload.production_contract.body_sha256);
  assert.equal(result.body_image_evidence.reason, 'image_missing');
  assert.equal(fixture.events.includes('prepare-modal'), true);assert.equal(fixture.events.includes('submission-intent'), false);
  for (const changed of [body.trim(), `${body}\n`, body.replace('原文', '被改正文')]) {
    const invalid = publicationFixture({payloadOverride: {...payload, content_markdown: changed},
      expectationBuilder: __test.buildCsdnBodyImageExpectation});
    await assert.rejects(invalid.publish(), /生产合同/);
    assert.deepEqual(invalid.events, ['cleanup']);
  }
});


test('the actual CSDN publication caller forwards the frozen summary separately from its title', async () => {
  const summary = '摘要描述文章的范围与结论，不能由标题替代。';
  const fixture = publicationFixture({payloadOverride: {article_title: '这是不同的标题', summary},
    landing: {url: 'https://mp.csdn.net/mp_blog/creation/success/123?articleId=123', hasArticleId: true}});
  assert.equal((await fixture.publish()).success, true);
  assert.deepEqual(fixture.prepareSummaries, [summary]);
});

test('two-image article publication preserves source UTF-8, forces its reviewed cover and rechecks media before final intent', async () => {
  const body = '# 原稿\n\n这是两张审定配图的文章。\n', sha = value => crypto.createHash('sha256').update(value).digest('hex');
  const payload = {source_article_id: 1922, content_markdown: body,
    production_contract: {version: 'article-media-v1', source_article_id: 1922, body_sha256: sha(body), manifest_sha256: 'a'.repeat(64), images: [
      {role: 'cover', sha256: 'b'.repeat(64), width: 1440, height: 1080, insert_at: 'start'},
      {role: 'body_card', sha256: 'c'.repeat(64), width: 1440, height: 900, insert_at: 'end'}]},
    image_assets: [{role: 'cover', sha256: 'b'.repeat(64)}, {role: 'body_card', sha256: 'c'.repeat(64)}]};
  for (const verified of [false, true]) {
    let observed;
    const proof = {contract_version: 'article-media-v1', verified, reason: verified ? 'verified' : 'image_missing'};
    const fixture = publicationFixture({payloadOverride: payload, imageAssets: [{path: '/reviewed-cover.png'}],
      expectationBuilder: (p, source) => {observed = source;return __test.buildCsdnBodyImageExpectation(p, source);},
      seriesImageState: {ok: verified, body_image_evidence: proof},
      landing: {url: 'https://mp.csdn.net/mp_blog/creation/success/123?articleId=123', hasArticleId: true}});
    const result = await fixture.publish();
    assert.equal(observed, body);assert.equal(sha(observed), payload.production_contract.body_sha256);
    assert.deepEqual(fixture.prepareForces, [true]);assert.equal(result.success, verified);
    assert.equal(fixture.events.filter(event => event === 'submission-intent').length, verified ? 1 : 0);
    assert.equal(fixture.events.filter(event => event === 'final-click').length, verified ? 1 : 0);
    assert.equal(fixture.events.includes('body-image-readback'), true);
  }
});
