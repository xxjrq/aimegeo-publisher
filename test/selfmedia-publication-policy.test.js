const assert = require('node:assert/strict');
const test = require('node:test');
const { submissionAlreadyStarted, classifyPublication, publicArticleURL, safePublicationResult } = require('../src/selfmedia-publication-policy');

test('typed local asset preflight preserves explicit zero without clearing a final intent',()=>{
 const {normalizeLocalPreparationError}=require('../src/selfmedia-publication-policy');
 const error=Object.assign(new Error('本机原图未匹配'),{code:'publication_local_asset_preflight_failed',phase:'local_asset_validation'});
 const zero=normalizeLocalPreparationError(error,false);
 assert.equal(zero.submit_count,0);assert.equal(zero.submission_uncertain,false);assert.equal(zero.no_resubmit,true);
 assert.equal(zero.requires_user_action,false);assert.equal(zero.failure_code,error.code);
 assert.equal(normalizeLocalPreparationError(error,true),null);
 assert.equal(normalizeLocalPreparationError(new Error('本机原图未匹配'),false),null);
 assert.equal(normalizeLocalPreparationError({...error,phase:'submit'},false),null);
});

test('native appeal and identity requirements remain owner work; local formatting errors do not',()=>{
 const {protectNativeOutcome}=require('../src/selfmedia-publication-policy');
 for(const message of ['平台要求账号申诉','请补充身份资料','需要完成实名认证']){
   const r=protectNativeOutcome({success:false,status:'needs_user_action',message,submit_count:0,submission_uncertain:false},false);
   assert.equal(r.status,'needs_user_action');assert.equal(r.requires_user_action,true);
 }
 const local=protectNativeOutcome({success:false,status:'needs_user_action',message:'封面截图超时，未提交',submit_count:0,submission_uncertain:false},false);
 assert.equal(local.status,'failed');assert.notEqual(local.requires_user_action,true);
});

test('an account waiting for its owner never enters the native publisher',async()=>{
 const {PublishService}=require('../src/publish-service');let final=0;
 const result=await new PublishService().publishToPlatform({id:'manual-account-test',record_id:1,module_key:'publish.self_tasks',action:'publish',payload:{platform:'csdn',publication_manual_action:{status:'required',message:'平台要求账号申诉'}},beforeSubmit:async()=>{final++;}});
 assert.equal(result.status,'needs_user_action');assert.equal(result.requires_user_action,true);assert.equal(result.submit_count,0);assert.equal(final,0);
});

test('XHS reviewed native stage keeps its resume path and ordered card metadata through result normalization',()=>{
  const stage={success:true,status:'draft_ready',platform:'小红书',submit_count:0,requires_native_visual_review:true,evidenceDir:'/private/evidence/xhs-stage',
    resume_proof_path:'/private/evidence/xhs-stage/xhs-long-retained-proof.json',
    ordered_images:[{index:1,path:'/private/evidence/xhs-stage/native-card-01.png',sha256:'a'.repeat(64),width:1086,height:1448,bytes:123,loaded:true,role:'approved_cover_vertical',base64:'must-not-be-retained'}]};
  const result=safePublicationResult(safePublicationResult(stage));
  assert.equal(result.requires_native_visual_review,true);assert.equal(result.resume_proof_path,stage.resume_proof_path);
  assert.deepEqual(result.ordered_images,stage.ordered_images.map(({base64,...metadata})=>metadata));
  assert.equal(safePublicationResult({...stage,status:'submitted',submit_count:1}).ordered_images,undefined);
  assert.equal(safePublicationResult({...stage,resume_proof_path:'/other/draft.json'}).resume_proof_path,undefined);
  assert.equal(safePublicationResult({...stage,ordered_images:[{...stage.ordered_images[0],path:123}]}).ordered_images,undefined);
});

test('submitted, localized published, and interrupted submit intent require readback instead of repost', () => {
  for (const task of [{status:'submitted'}, {status:'已发布'}, {status:'草稿',payload:{publication_status:'submitted'}}, {status:'failed',payload:{submission_intent_at:'2026-10-07T00:00:00Z'}}, {payload:{platform_article_id:'167212434'}}]) assert.equal(submissionAlreadyStarted(task), true);
  assert.equal(submissionAlreadyStarted({status:'draft',payload:{}}), false);
});
test('native success or published label alone remains submitted', () => {
  assert.equal(classifyPublication({success:true,status:'published',publishURL:'https://mp.toutiao.com/profile_v4/manage/content/all'}), 'submitted');
  assert.equal(classifyPublication({success:true,publishURL:'https://blog.csdn.net/author/article/details/123'}), 'submitted');
  assert.equal(classifyPublication({success:true,status:'draft_only'}), 'draft_only');
  assert.equal(classifyPublication({success:true,dry_run:true}), 'dry_run_ready');
});
test('public requires management, anonymous full content, author and stable URL together', () => {
  const result={success:true,publishURL:'https://blog.csdn.net/author/article/details/123',evidence:{publicReadbackVerified:true,anonymousPublicReadback:true,managementSeen:true,titleMatched:true,bodyMatched:true,accountMatched:true}};
  assert.equal(classifyPublication(result), 'published');
  for(const field of Object.keys(result.evidence)) assert.equal(classifyPublication({...result,evidence:{...result.evidence,[field]:false}}), 'submitted');
  assert.equal(classifyPublication({...result,publishURL:'https://mp.toutiao.com/preview_article/123'}), 'submitted');
  assert.equal(publicArticleURL('https://www.bilibili.com/opus/1256033142452518917'),'https://www.bilibili.com/opus/1256033142452518917');
  assert.equal(publicArticleURL('https://www.xiaohongshu.com/explore/abcd?xsec_token=secret'),'');
});
test('account-specific submission does not block another bound account', () => {
  const task={status:'已提交',payload:{platform:'csdn',publication_executions:{'csdn:410':{publication_status:'submitted',submission_intent_at:'2026-10-07T00:00:00Z'}}}};
  assert.equal(submissionAlreadyStarted(task,{platform:'csdn',accountId:410}),true);
  assert.equal(submissionAlreadyStarted(task,{platform:'csdn',accountId:411}),false);
});
test('only the exact numeric Baijiahao public identifier query is allowed', () => {
  const url='https://baijiahao.baidu.com/s?id=1878362098871728014';
  assert.equal(publicArticleURL(url),url);
  for(const value of [url+'&token=private',url+'&id=123',url+'#private','https://baijiahao.baidu.com.evil/s?id=1878362098871728014','https://user@baijiahao.baidu.com/s?id=1878362098871728014']) assert.equal(publicArticleURL(value),'');
  const verified={success:true,public_url:url,public_readback_verified:true,anonymous_public_readback:true,management_seen:true,title_matched:true,body_matched:true,identity_verified:true};
  assert.equal(classifyPublication(verified),'published');
  assert.equal(classifyPublication({...verified,anonymous_public_readback:false}),'submitted');
});
test('native tag receipt retains only the verified names and observation time',()=>{
  const proof={verified:true,tags:['文章发布','公开核验'],observed_at:'2026-10-15T00:00:00Z',authorization:'never-copy'};
  const result=safePublicationResult({native_tags_verified:true,native_tags_verification:proof});
  assert.deepEqual(result.native_tags_verification,{verified:true,tags:proof.tags,observed_at:proof.observed_at});
  assert.equal(JSON.stringify(result).includes('never-copy'),false);
  const bad=safePublicationResult({native_tags_verified:true,native_tags_verification:{...proof,tags:[{name:'伪实体'}]}});
  assert.equal(bad.native_tags_verified,false);assert.equal(bad.native_tags_verification,undefined);
});

test('video receipts retain six verified platform tags while article limits stay enforced', () => {
  const proof = {verified: true, tags: ['AI日报', 'AI资讯', 'Anthropic', 'AI工具', '开源模型', 'AI代理'], observed_at: '2026-10-19T10:00:00Z'};
  const video = safePublicationResult({content_type: 'video', native_tags_verified: true, native_tags_verification: proof});
  assert.deepEqual(video.native_tags_verification.tags, proof.tags);
  assert.equal(video.native_tags_verified, true);
  assert.equal(safePublicationResult({content_type: 'article', native_tags_verified: true, native_tags_verification: proof}).native_tags_verified, false);
  const tooMany = {...proof, tags: Array.from({length: 11}, (_, i) => `标签${i}`)};
  assert.equal(safePublicationResult({content_type: 'video', native_tags_verified: true, native_tags_verification: tooMany}).native_tags_verified, false);
});

test('body image receipt retains bounded native source evidence without claiming a platform byte hash or public success', () => {
  const source = 'https://raw.githubusercontent.com/xxjrq/project/' + 'a'.repeat(40) + '/icon-512.png';
  const proof = {version: 1, source: 'csdn_native_preview', observed_at: '2026-10-15T00:00:00Z',
    verified: true, reason: 'verified', preview_found: true, project_slug: 'project', source_article_id: 1673, body_sha256: 'b'.repeat(64),
    expected: [{role: 'official_project_logo', source_url: source, sha256: 'c'.repeat(64), width: 512, height: 512}],
    images: [{src: 'https://i-blog.csdnimg.cn/direct/project.png', current_src: 'https://i-blog.csdnimg.cn/direct/project.png',
      original_source_url: source, original_source_attribute: 'data-original-src', match: 'explicit_original_source',
      complete: true, natural_width: 512, natural_height: 512, verified: true,
      authorization: 'never-copy', sha256: 'do-not-claim-platform-hash'}], authorization: 'never-copy'};
  const safe = safePublicationResult({success: true, status: 'submitted', body_image_evidence: proof});
  assert.equal(safe.body_image_evidence.verified, true);assert.equal(safe.body_image_evidence.images[0].match, 'explicit_original_source');
  assert.equal(classifyPublication(safe), 'submitted');assert.equal(safe.body_image_evidence.images[0].sha256, undefined);
  assert.equal(JSON.stringify(safe).includes('never-copy'), false);
  for (const change of [image => {image.natural_width = 1;image.natural_height = 1;}, image => {image.complete = false;},
    image => {image.current_src = 'https://i-blog.csdnimg.cn/placeholder.png';},
    image => {image.original_source_url = 'https://other.example/logo.png';},
    image => {image.current_src = 'https://evil.example/project.png?token=never-copy';image.src = image.current_src;}]) {
    const altered = structuredClone(proof);change(altered.images[0]);
    const result = safePublicationResult({body_image_evidence: altered});
    assert.equal(result.body_image_evidence.verified, false);assert.equal(JSON.stringify(result).includes('never-copy'), false);
  }
  assert.equal(safePublicationResult({body_image_evidence: {...proof, expected: [null]}}).body_image_evidence, undefined);
});

async function articleMediaProofFixture() {
  const crypto = require('node:crypto'), vm = require('node:vm'), path = require('node:path');
  const {createRequire} = require('node:module');
  const {JSDOM} = createRequire(path.resolve(__dirname, '../../../app/frontend/package.json'))('jsdom');
  const {buildCsdnArticleMediaExpectation, renderCsdnArticleMediaMarkdown} = require('../src/selfmedia/csdn-body-images');
  const {__test} = require('../src/publish-service');
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  const body = '# 两图文章\n\n这是审定原稿。\n\n## 准备\n\n核对来源。\n\n## 完成\n\n保留原始字节。\n';
  const definitions = [{role: 'cover', sha256: hash('cover fixture'), width: 1440, height: 1080, insert_at: 'start'},
    {role: 'body_card', sha256: hash('body card fixture'), width: 1440, height: 900, insert_at: 'end'}];
  const expectation = buildCsdnArticleMediaExpectation({source_article_id: 1922,
    production_contract: {version: 'article-media-v1', source_article_id: 1922, body_sha256: hash(body), manifest_sha256: hash('manifest fixture'), images: definitions},
    image_assets: definitions.map(({role, sha256}) => ({role, sha256}))}, body);
  const mappings = definitions.map((image, index) => ({source: 'csdn_native_upload', verified: true, file_count: 1,
    role: image.role, source_article_id: expectation.source_article_id, body_sha256: expectation.body_sha256,
    manifest_sha256: expectation.manifest_sha256, source_sha256: image.sha256,
    native_url: `https://i-blog.csdnimg.cn/direct/${String(index + 1).repeat(32)}.png`,
    observed_at: '2026-10-18T01:00:00.000Z', complete: true, natural_width: image.width, natural_height: image.height}));
  const rendered = renderCsdnArticleMediaMarkdown(body, expectation, mappings);
  const dom = new JSDOM('<input class="article-bar__title--input" value="两图文章"><pre class="editor__inner"></pre>'
    + '<div class="layout__panel--preview"><div class="preview__inner-2 markdown_views"></div></div>', {runScripts: 'outside-only'});
  try {
    dom.window.document.querySelector('pre').textContent = rendered;
    definitions.forEach((image, index) => {
      const img = dom.window.document.createElement('img');img.src = mappings[index].native_url;
      Object.defineProperties(img, {complete: {value: true}, naturalWidth: {value: image.width}, naturalHeight: {value: image.height}});
      dom.window.document.querySelector('.markdown_views').append(img);
    });
    const page = {evaluateFunction: async (fn, ...args) => vm.runInContext(`(${fn.toString()})(...${JSON.stringify(args)})`, dom.getInternalVMContext())};
    const state = await __test.captureCsdnMarkdownState(page, rendered, '两图文章', {...expectation, upload_mappings: mappings, rendered_body_sha256: hash(rendered)});
    assert.equal(state.ok, true);assert.equal(state.body_image_evidence.verified, true);
    return state.body_image_evidence;
  } finally {dom.window.close();}
}

test('two-image receipt persists the real native helper evidence with exact article, hashes, roles and original load dimensions', async () => {
  const proof = await articleMediaProofFixture(), frozen = JSON.stringify(proof);
  proof.authorization = 'never-copy';proof.expected[0].base64 = 'never-copy';proof.upload_mappings[0].token = 'never-copy';
  proof.images[0].sha256 = 'do-not-claim-platform-hash';proof.images[1].cookie = 'never-copy';
  const receipt = safePublicationResult({success: true, status: 'submitted', body_image_evidence: proof});
  const saved = receipt.body_image_evidence;
  assert.equal(saved.verified, true);assert.equal(saved.contract_version, 'article-media-v1');
  assert.equal(saved.source_article_id, 1922);assert.equal(saved.body_sha256, proof.body_sha256);
  assert.equal(saved.manifest_sha256, proof.manifest_sha256);assert.equal(saved.rendered_body_sha256, proof.rendered_body_sha256);
  assert.deepEqual(saved.expected, JSON.parse(frozen).expected);assert.deepEqual(saved.upload_mappings, JSON.parse(frozen).upload_mappings);
  assert.equal(saved.images[1].role, 'body_card');assert.equal(saved.images[1].natural_height, 900);
  assert.equal(saved.images[0].sha256, undefined);assert.equal(JSON.stringify(saved).includes('never-copy'), false);
  assert.equal(classifyPublication(receipt), 'submitted');
  assert.equal(proof.authorization, 'never-copy'); // Sanitization never mutates the incoming audit record.
});

test('two-image receipt rejects wrong binding, malformed hashes, duplicate roles or URLs and incomplete mappings', async () => {
  const proof = await articleMediaProofFixture();
  const edits = [
    p => {p.version = 2;}, p => {p.source = 'unchecked';}, p => {p.source_article_id = 0;},
    p => {p.source_article_id++;}, p => {p.body_sha256 = '0'.repeat(64);}, p => {p.body_sha256 = 'malformed';},
    p => {p.manifest_sha256 = '0'.repeat(64);}, p => {p.rendered_body_sha256 = 'malformed';},
    p => {p.expected.reverse();}, p => {p.expected[1].role = 'cover';}, p => {p.expected[1].insert_at = 'start';},
    p => {p.expected[0].width = 0;}, p => {p.expected[0].height = 4097;}, p => {p.expected[0].sha256 = 'malformed';},
    p => {p.expected.push(p.expected[0]);}, p => {p.expected.pop();},
    p => {p.upload_mappings.pop();}, p => {p.upload_mappings.reverse();},
    p => {p.upload_mappings[1].source_article_id++;}, p => {p.upload_mappings[1].body_sha256 = '0'.repeat(64);},
    p => {p.upload_mappings[1].manifest_sha256 = '0'.repeat(64);}, p => {p.upload_mappings[1].source_sha256 = '0'.repeat(64);},
    p => {p.upload_mappings[1].native_url = p.upload_mappings[0].native_url;},
    p => {p.upload_mappings[0].native_url += '?token=never-copy';}, p => {p.upload_mappings[0].native_url += '#pic_center';},
    p => {p.upload_mappings[0].native_url = 'https://evil.example/image.png';},
    p => {p.upload_mappings[0].natural_height = 1;}, p => {p.upload_mappings[0].complete = false;},
    p => {p.upload_mappings[0].source = 'synthetic';}, p => {p.upload_mappings[0].file_count = 2;},
    p => {p.upload_mappings[0].source_url = 'https://example.com/pretend-logo.png';},
    p => {p.observed_at = 'invalid date';}, p => {p.upload_mappings[0].observed_at = 'invalid date';},
    p => {p.upload_mappings[0].observed_at = '2999-01-01T00:00:00Z';},
    p => {p.images.pop();}, p => {p.images.push(p.images[0]);}, p => {p.images[1].role = 'cover';},
    p => {p.expected[1].sha256 = p.expected[0].sha256;p.upload_mappings[1].source_sha256 = p.expected[0].sha256;}
  ];
  for (let index = 0; index < edits.length; index++) {
    const altered = structuredClone(proof);edits[index](altered);
    const saved = safePublicationResult({body_image_evidence: altered});
    assert.equal(saved.body_image_evidence, undefined, `mutation ${index} must not persist a valid proof`);
    assert.equal(JSON.stringify(saved).includes('never-copy'), false);
  }
});

test('two-image receipt independently downgrades claimed native load success on placeholders, wrong sizes and selected source mismatches', async () => {
  const proof = await articleMediaProofFixture();
  for (const change of [
    p => {p.preview_found = false;}, p => {p.verified = false;}, p => {p.images[0].verified = false;},
    p => {p.images[0].complete = false;}, p => {p.images[0].natural_width = 1;}, p => {p.images[1].natural_height = 0;},
    p => {p.images[1].current_src = p.images[0].src;},
    p => {p.images[1].current_src = 'data:image/png;base64,never-copy';},
    p => {p.images[1].current_src = 'https://evil.example/placeholder.png?token=never-copy';},
    p => {p.images[1].match = 'original_url';}
  ]) {
    const altered = structuredClone(proof);change(altered);
    const result = safePublicationResult({body_image_evidence: altered});
    assert.equal(result.body_image_evidence.verified, false);assert.equal(JSON.stringify(result).includes('never-copy'), false);
  }
});


test('new native publishers retain only canonical Zhihu and Juejin article URLs',()=>{
  const {publicArticleURL,executionKey}=require('../src/selfmedia-publication-policy');
  assert.equal(publicArticleURL('https://zhuanlan.zhihu.com/p/123'),'https://zhuanlan.zhihu.com/p/123');
  assert.equal(publicArticleURL('https://juejin.cn/post/456'),'https://juejin.cn/post/456');
  for(const url of ['https://juejin.cn/editor/drafts/new','https://zhuanlan.zhihu.com/write','https://juejin.cn/post/456?token=private','https://zhuanlan.zhihu.com.evil.test/p/123'])assert.equal(publicArticleURL(url),'');
  assert.equal(executionKey('掘金',42),'juejin:42');
  assert.equal(executionKey('博客园',42),'cnblogs:42');
  assert.equal(publicArticleURL('https://www.cnblogs.com/example/p/123.html'),'https://www.cnblogs.com/example/p/123.html');
  assert.equal(publicArticleURL('https://www.cnblogs.com/example/p/123'),'https://www.cnblogs.com/example/p/123');
  for (const url of ['https://www.cnblogs.com/example/p/123/edit', 'https://www.cnblogs.com/example/p/123.html?token=private', 'https://www.cnblogs.com.evil.test/example/p/123']) assert.equal(publicArticleURL(url), '');
  assert.equal(publicArticleURL('https://i.cnblogs.com/posts/edit'),'');
});

test('Weibo article receipts keep the exact public article ID and exclude editor or sensitive URLs',()=>{
  const {publicArticleURL,executionKey}=require('../src/selfmedia-publication-policy');
  const url='https://weibo.com/ttarticle/p/show?id=2309405234567890123456';
  assert.equal(publicArticleURL(url),url);
  assert.equal(executionKey('微博',2189),'weibo:2189');
  for(const invalid of [url+'&token=private',url+'#editor',url.replace('weibo.com','weibo.com.evil.test'),
    url.replace('https://','http://'),'https://card.weibo.com/article/v5/editor#/draft/3866185',
    'https://weibo.com/ttarticle/p/show?id=1'])assert.equal(publicArticleURL(invalid),'');
});

test('native unknown after a dispatch intent stays unknown without a fabricated user challenge',()=>{
 const{classifyDispatchedPublication}=require('../src/selfmedia-publication-policy');
 const native={success:false,status:'submission_unknown',platform:'知乎',submit_count:1,submission_uncertain:true,no_resubmit:true,message:'知乎已点击一次投稿，回执待核验'};
 assert.equal(classifyDispatchedPublication(native,true),'submission_unknown');
 const safe=safePublicationResult({...native,status:classifyDispatchedPublication(native,true)});assert.equal(safe.status,'submission_unknown');assert.equal(safe.submit_count,1);assert.equal(safe.no_resubmit,true);
 assert.equal(classifyDispatchedPublication({success:false,status:'needs_user_action',message:'安全验证'},true),'needs_user_action');
 assert.equal(classifyDispatchedPublication({success:false,status:'failed'},false),'failed');
 assert.equal(classifyDispatchedPublication({success:true,status:'submitted'},true),'submitted');
});

test('preparation-only failures carry explicit zero, while any requested intent keeps uncertainty conservative',()=>{
 const {normalizePreparationFailure}=require('../src/selfmedia-publication-policy');const early={success:false,status:'format_failed',message:'timeout'};
 assert.deepEqual({...normalizePreparationFailure(early,false)},{...early,status:'failed',failure_kind:'native_preparation',failure_code:'format_failed',submit_count:0,submission_uncertain:false,no_resubmit:true,requires_user_action:false});
 assert.strictEqual(normalizePreparationFailure(early,true),early);
 for(const unsafe of[{...early,submit_count:1},{...early,submission_uncertain:true},{success:false,status:'submission_unknown'},{success:false,status:'failed'}])assert.strictEqual(normalizePreparationFailure(unsafe,false),unsafe);
})

test('only the typed pre-editor title validator can become a proven-zero exception result',async()=>{
 const {PublishService}=require('../src/publish-service');const p=new PublishService();p.publishObservedPlatform=async()=>{throw Object.assign(Error('title too long'),{code:'toutiao_explicit_short_title_required'})};
 const r=await p.publishToPlatform({});assert.equal(r.submit_count,0);assert.equal(r.submission_uncertain,false);assert.equal(r.no_resubmit,true);
 p.publishObservedPlatform=async()=>{throw Error('lost POST acknowledgement')};await assert.rejects(p.publishToPlatform({}),/lost POST/);
})

test('a verified native quota refusal stays certain after the final intent; lost intent acknowledgements stay unknown',()=>{
 const {protectNativeOutcome}=require('../src/selfmedia-publication-policy');
 const refused={success:false,status:'failed',submit_count:1,submission_uncertain:false,native_rejection:{verified:true,accepted:false,submission_uncertain:false}};
 const exact=protectNativeOutcome(refused,true);assert.equal(exact.status,'failed');assert.equal(exact.submission_uncertain,false);assert.equal(exact.submit_count,1);
 const lost=protectNativeOutcome({success:false,status:'failed'},true);assert.equal(lost.status,'submission_unknown');assert.equal(lost.submission_uncertain,true);assert.equal(lost.no_resubmit,true);
 const fake=protectNativeOutcome({...refused,native_rejection:{verified:false,accepted:false}},true);assert.equal(fake.submission_uncertain,true);
})

test('internal zero-submit cover failures do not request human action, while native security challenges do',()=>{
 const {normalizePreparationFailure,classifyDispatchedPublication}=require('../src/selfmedia-publication-policy');
 const cover={success:false,status:'needs_user_action',submit_count:0,message:'封面未确认，已停止发布'};
 const normalized=normalizePreparationFailure(cover,false);assert.equal(normalized.status,'failed');assert.equal(normalized.submission_uncertain,false);
 const challenge={success:false,status:'needs_user_action',submit_count:0,message:'安全验证'};
 assert.strictEqual(normalizePreparationFailure(challenge,false),challenge);assert.equal(classifyDispatchedPublication(challenge,false),'needs_user_action');
})

test('typed native hydration failure is zero-final only before the formal submit boundary',()=>{
 const {normalizeLocalPreparationError}=require('../src/selfmedia-publication-policy');
 const e=Object.assign(Error('百家号原生完整正文、表格或原图未确认，未投稿'),{code:'baijiahao_native_content_not_ready',phase:'native_pre_submit_content',native_pre_submit_verified:true});
 const r=normalizeLocalPreparationError(e,false);assert.equal(r.submit_count,0);assert.equal(r.submission_uncertain,false);assert.equal(r.requires_user_action,false);
 assert.equal(normalizeLocalPreparationError(e,true),null);assert.equal(normalizeLocalPreparationError({...e,native_pre_submit_verified:false},false),null);assert.equal(normalizeLocalPreparationError(Error(e.message),false),null);
});

 test('explicit zero failure remains pending despite old draft and no-resubmit metadata',()=>{
  const execution={success:false,publication_status:'failed',submit_count:0,submission_uncertain:false,no_resubmit:true,platform_article_id:'saved-draft'};
  const task={status:'failed',payload:{publication_executions:{'baijiahao:349':execution}}};
  assert.equal(submissionAlreadyStarted(task,{platform:'baijiahao',accountId:349}),false);
  for(const change of [{submit_count:1},{submission_uncertain:true},{submission_intent_at:'2026-10-29T00:00:00Z'},{success:true},{public_url:'https://example.com/article'},{publication_status:'submitted'}])
   assert.equal(submissionAlreadyStarted({...task,payload:{publication_executions:{'baijiahao:349':{...execution,...change}}}},{platform:'baijiahao',accountId:349}),true);
 });

test('task failure-limit display does not turn a proven zero submission into an unknown native result',()=>{
 const item={publication_status:'needs_user_action',last_attempt_status:'failed',submit_count:0,submission_uncertain:false,success:false,no_resubmit:true,submission_retry:{state:'manual_required',failure_count:4}};
 const check=execution=>submissionAlreadyStarted({status:'needs_user_action',payload:{publication_executions:{'baijiahao:349':execution}}},{platform:'baijiahao',accountId:349});
 assert.equal(check(item),false);
 for(const change of [{submission_uncertain:true},{submit_count:1},{success:true},{requires_user_action:true},{last_attempt_status:'submitted'},{submission_retry:{state:'pending',failure_count:1}}])assert.equal(check({...item,...change}),true);
});
