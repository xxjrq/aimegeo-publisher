const test = require('node:test');
const assert = require('node:assert/strict');
const { PublishService, __test } = require('../src/publish-service');
const { classifyPublication, safePublicationResult } = require('../src/selfmedia-publication-policy');

const payload = {
  username: 'weixin_56024418',
  publish_mode: 'update',
  existing_publication_record_id: 11,
  existing_publication: {
    platform_article_id: '166644508',
    publish_url: 'https://blog.csdn.net/weixin_56024418/article/details/166644508'
  }
};

test('CSDN update binds an existing article to its observed management editor route', () => {
  const update = __test.validateCsdnUpdateRequest(payload, 'csdn');
  assert.deepEqual(update, {
    articleId: '166644508',
    publishURL: payload.existing_publication.publish_url,
    username: 'weixin_56024418'
  });
  assert.equal(__test.buildCsdnEditURL(update.articleId), 'https://mp.csdn.net/mp_blog/creation/editor/166644508');
  assert.equal(__test.isCsdnEditorTarget('https://mp.csdn.net/mp_blog/creation/editor/166644508', update.articleId), true);
  assert.equal(__test.isCsdnEditorTarget('https://mp.csdn.net/mp_blog/creation/editor/166644509', update.articleId), false);
});

test('CSDN update requires the current browser profile username to match the original URL author', async () => {
  const update = __test.validateCsdnUpdateRequest(payload, 'csdn');
  const page = profile => ({ evaluateFunction: async () => profile });
  const profile = { login_detected: true, platform_user_id: '123', username: 'weixin_56024418' };
  assert.equal((await __test.assertCsdnUpdateAccount(page(profile), { ...payload, platform_user_id: '123' }, update)).username, profile.username);
  await assert.rejects(
    __test.assertCsdnUpdateAccount(page({ ...profile, username: 'another_user' }), { ...payload, platform_user_id: '123' }, update),
    /账号与原文所属账号不匹配/
  );
  assert.throws(() => __test.validateCsdnUpdateRequest({ ...payload, username: '' }, 'csdn'), /绑定账号用户名/);
});

test('CSDN update refuses missing, malformed, foreign-platform, or cross-account targets', () => {
  assert.throws(() => __test.validateCsdnUpdateRequest({ username: payload.username }, 'csdn'), /existing_publication/);
  assert.throws(() => __test.validateCsdnUpdateRequest({ ...payload, existing_publication_record_id: 0 }, 'csdn'), /existing_publication_record_id/);
  assert.throws(() => __test.validateCsdnUpdateRequest({ ...payload, existing_publication: { ...payload.existing_publication, platform_article_id: '../1' } }, 'csdn'), /platform_article_id/);
  assert.throws(() => __test.validateCsdnUpdateRequest({ ...payload, existing_publication: { ...payload.existing_publication, platform: 'bilibili' } }, 'csdn'), /平台/);
  assert.throws(() => __test.validateCsdnUpdateRequest({ ...payload, existing_publication: { ...payload.existing_publication, publish_url: 'https://blog.csdn.net/another/article/details/166644508' } }, 'csdn'), /绑定账号/);
  assert.throws(() => __test.validateCsdnUpdateRequest({ ...payload, existing_publication: { ...payload.existing_publication, publish_url: 'https://blog.csdn.net/weixin_56024418/article/details/166644509' } }, 'csdn'), /文章 ID/);
});

test('CSDN update rejects URL credentials, explicit ports, queries, fragments and alternate paths', () => {
  const publicURL = payload.existing_publication.publish_url;
  const editorURL = __test.buildCsdnEditURL('166644508');
  const alternatives = url => [
    url.replace('https://', 'https://user:password@'),
    url.replace('.net/', '.net:443/'),
    url.replace('.net/', '.net:8443/'),
    `${url}?from=console`, `${url}?`, `${url}#content`, `${url}#`,
    `${url}/`, ` ${url}`, url.replace('.net/', '.net//')
  ];
  for (const url of alternatives(publicURL)) {
    assert.throws(() => __test.validateCsdnUpdateRequest({
      ...payload, existing_publication: { ...payload.existing_publication, publish_url: url }
    }, 'csdn'), /公开链接/, url);
  }
  for (const url of alternatives(editorURL)) {
    assert.equal(__test.isCsdnEditorTarget(url, '166644508'), false, url);
  }
  for (const recordID of [true, {}, '1e3', '1.0', -1, 0, 1.5]) {
    assert.throws(() => __test.validateCsdnUpdateRequest({ ...payload, existing_publication_record_id: recordID }, 'csdn'), /existing_publication_record_id/);
  }
});

test('update entrypoints reject other platforms and invalid targets before opening an environment', async () => {
  const service = new PublishService();
  for (const platform of ['bilibili', 'unknown']) {
    for (const dry_run of [false, true]) {
      await assert.rejects(service.publishToPlatform({ payload: { ...payload, platform, dry_run } }), /拒绝将更新任务转为新建发布/);
    }
    await assert.rejects(service.previewPlatformDraft({ payload: { ...payload, platform } }), /拒绝将更新任务转为新建发布/);
  }
  for (const method of ['publishToPlatform', 'previewPlatformDraft']) {
    await assert.rejects(service[method]({ payload: { platform: 'csdn', publish_mode: 'update', dry_run: true } }), /existing_publication/);
  }
});

test('original easy-upload article structure matches rendered text without image alt, list or code markers', () => {
  // A structural excerpt from the original article 166644508, including its HTML image and fenced workflow.
  const title = 'easy-upload：AI 自动发布到多个平台';
  const markdown = [
    `# ${title}`, '',
    '<img src="https://raw.githubusercontent.com/xxjrq/easy-upload/main/assets/icon-512.png" alt="easy-upload 官方图标" width="96" height="96" />', '',
    '这是“我的 100 个开源项目”系列的一篇，今天只讲一个具体项目：**easy-upload**。', '',
    '任务开始前，需要明确选择目标 `browserId` 和账号别名。', '',
    '一个上传任务可以包含：', '',
    '- 视频或按顺序排列的图文图片；',
    '- 独立封面；',
    '- 标题、描述和标签；', '',
    '## 一次多平台任务怎么走', '',
    '```text', '准备本地素材', '→ validate 检查任务', '→ plan 生成操作计划', '→ 记录真实状态', '```', '',
    '项目地址：', '',
    '- GitHub：https://github.com/xxjrq/easy-upload',
    '- 浏览器底座：https://github.com/xxjrq/easy-webbridge'
  ].join('\n');
  const renderedBody = [
    '这是“我的 100 个开源项目”系列的一篇，今天只讲一个具体项目：easy-upload。',
    '任务开始前，需要明确选择目标 browserId 和账号别名。',
    '一个上传任务可以包含：',
    '视频或按顺序排列的图文图片；', '独立封面；', '标题、描述和标签；',
    '一次多平台任务怎么走',
    '准备本地素材', '→ validate 检查任务', '→ plan 生成操作计划', '→ 记录真实状态',
    '项目地址：', 'GitHub：https://github.com/xxjrq/easy-upload', '浏览器底座：https://github.com/xxjrq/easy-webbridge'
  ].join('\n');
  const expectedBody = __test.csdnMarkdownBodyText(markdown, title);
  assert.equal(expectedBody.replace(/\s/g, ''), renderedBody.replace(/\s/g, ''));
  assert.equal(__test.compareCsdnPublicReadback({ articleId: '166644508', url: payload.existing_publication.publish_url, title, body: renderedBody }, {
    articleId: '166644508', publishURL: payload.existing_publication.publish_url, title, body: expectedBody
  }).verified, true);
});

test('Markdown readback handles every quote and list line while retaining code and literal words', () => {
  const markdown = [
    '> 第一条引用', '> 第二条引用', '1. 第一项', '2. 第二项', '- [x] 已完成',
    '![图片说明](https://example.org/icon.png)', '<div>可见 HTML <b>正文</b></div>',
    '**加粗** 和 _斜体_，snake_case_word https://example.org/a_b_c',
    '`x_y_z`', '```js', 'const value = "<tag>_literal_";', '```'
  ].join('\n');
  assert.equal(__test.csdnMarkdownToPlainText(markdown).replace(/\s/g, ''), [
    '第一条引用', '第二条引用', '第一项', '第二项', '已完成', '可见HTML正文',
    '加粗和斜体，snake_case_wordhttps://example.org/a_b_c', 'x_y_z', 'constvalue="<tag>_literal_";'
  ].join(''));
});

test('CSDN update cannot resubmit or replace the original receipt when a returned article ID changes', async () => {
  const update = __test.validateCsdnUpdateRequest(payload, 'csdn');
  for (const response of [{ success: true, articleId: '166644509' }, { success: true }, { success: false, articleId: update.articleId }]) {
    let readbacks = 0;
    const result = await __test.completeCsdnUpdateSubmission(response, update, { readback: async () => { readbacks++; }, evidenceDir: 'evidence' });
    assert.equal(readbacks, 0);
    assert.equal(result.status, 'needs_user_action');
    assert.equal(result.submission_uncertain, true);
    assert.equal(result.no_resubmit, true);
    assert.equal(result.platform_article_id, update.articleId);
    assert.equal(result.publishURL, update.publishURL);
    assert.equal(result.publishedAt, '');
  }
});

test('authenticated update readback remains submitted until anonymous evidence is obtained', async () => {
  const update = __test.validateCsdnUpdateRequest(payload, 'csdn');
  for (const verified of [true, false]) {
    const result = await __test.completeCsdnUpdateSubmission({ success: true, articleId: update.articleId }, update, {
      readback: async () => ({ verified, titleMatched: verified, bodyMatched: verified, idMatched: true, urlMatched: true }),
      evidenceDir: 'evidence', title: '更新标题', imagePaths: []
    });
    const safe = safePublicationResult(result);
    assert.equal(classifyPublication(safe), verified ? 'submitted' : 'needs_user_action');
    assert.equal(safe.public_readback_verified, false);
    assert.equal(safe.anonymous_public_readback, false);
    assert.equal(safe.publishedAt, '');
    assert.match(safe.message, /匿名公开状态仍待核验/);
    if (!verified) {
      assert.equal(safe.no_resubmit, true);
      assert.equal(safe.submission_uncertain, true);
    }
  }
});

test('readback connection failure after update submission retains the receipt and prevents a second submit', async () => {
  const update = __test.validateCsdnUpdateRequest(payload, 'csdn');
  const result = await __test.completeCsdnUpdateSubmission({ success: true, articleId: update.articleId }, update, {
    readback: async () => { throw new Error('readback connection lost'); }, evidenceDir: 'evidence'
  });
  assert.equal(result.status, 'needs_user_action');
  assert.equal(result.submission_uncertain, true);
  assert.equal(result.no_resubmit, true);
  assert.equal(result.publishURL, update.publishURL);
  assert.equal(result.evidence.error, 'readback connection lost');
  assert.equal(result.anonymous_public_readback, false);
});

test('CSDN public readback only verifies the same article URL, ID, title, and full body', () => {
  const expected = {
    articleId: '166644508',
    publishURL: payload.existing_publication.publish_url,
    title: '更新后的标题',
    body: '第一段正文 第二段正文'
  };
  const state = {
    articleId: expected.articleId,
    url: expected.publishURL,
    title: expected.title,
    body: '第一段正文 第二段正文及其它内容'
  };
  assert.deepEqual(__test.compareCsdnPublicReadback(state, expected), {
    verified: true, titleMatched: true, bodyMatched: true, idMatched: true, urlMatched: true
  });
  assert.equal(__test.compareCsdnPublicReadback({ ...state, articleId: '166644509' }, expected).verified, false);
  assert.equal(__test.compareCsdnPublicReadback({ ...state, body: '只有第一段正文' }, expected).bodyMatched, false);
});
