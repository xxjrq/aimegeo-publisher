const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {readVideoPublicationFields, videoPreparationBinding, assertVideoPreparationBinding,
  videoPreparationFile, readVideoPreparation, saveVideoPreparation, prepareNativeVideoFields} = require('../src/video-native-fields');
const {douyinSavedFieldStatus, douyinRenderedCoversMatch} = require('../src/douyin-video-native');
const {prepareBilibiliVideoNativeFields} = require('../src/bilibili-video-native');

test('Douyin acceptance verifies both saved cover assets', () => {
  const portrait = 'https://creator-media.douyin.com/cover/portrait~jpeg';
  const landscape = 'https://creator-media.douyin.com/cover/landscape~jpeg';
  const covers = {portrait, landscape};
  const expectedCover = {portrait: {url: portrait + '?temporary=1'}, landscape: {url: landscape}};
  assert.deepEqual(douyinSavedFieldStatus({covers}, expectedCover),
    {status: 'verified', cover_verified: true});
  const mismatch = douyinSavedFieldStatus({covers: {portrait, landscape: portrait}}, expectedCover);
  assert.equal(mismatch.status, 'mismatch');
  assert.equal(mismatch.cover_verified, false);
  // mismatch 必须带出管理页实际保存的封面，才能区分"被重置成默认帧"与"换了 CDN key"。
  assert.equal(mismatch.actual_portrait, portrait);
  assert.equal(mismatch.actual_landscape, portrait);
  assert.equal(mismatch.expected_landscape, landscape);
  assert.deepEqual(douyinSavedFieldStatus({covers: {portrait}}, expectedCover), {status: 'pending'});
});

test('Douyin rejects video frames in either cover slot even when both file inputs were accepted', () => {
  assert.equal(douyinRenderedCoversMatch({portrait:0.023, landscape:0.017}), true);
  assert.equal(douyinRenderedCoversMatch({portrait:0.100, landscape:0.017}), false);
  assert.equal(douyinRenderedCoversMatch({portrait:0.023, landscape:0.111}), false);
  assert.equal(douyinRenderedCoversMatch({portrait:0.023}), false);
});

test('Bilibili restores the original category and keeps the verified cover on a resumed draft', async t => {
  const f = fixture(t);
  const fields = {cover:{sha256:'matched-cover'}, tags:['NVIDIA'], aiGenerated:false};
  const state = {category:'音乐', categoryPickerOpen:false, tags:['NVIDIA'], statement:'内容无需标注',
    cover:[{url:'https://i0.hdslb.com/cover.jpg',loaded:true}], coverModal:false};
  const previous = {category:'科技数码', cover:{phase:'complete',sha256:'matched-cover',native_url:state.cover[0].url}};
  const actions=[];
  const result = await prepareBilibiliVideoNativeFields({async evaluateFunction(fn, operation, value) {
    if (fn.name === 'readBilibiliVideoNative') return {...state};
    actions.push(operation);
    if (operation === 'category_open') state.categoryPickerOpen = true;
    if (operation === 'category_select') Object.assign(state,{category:value,categoryPickerOpen:false});
    return true;
  }},fields,{previous,evidenceDir:f.dir});
  assert.equal(result.ok, true);
  assert.deepEqual(actions, ['category_open','category_select']);
  assert.equal(result.proof.cover.native_url,previous.cover.native_url);
});

test('Douyin never publishes without portrait cover,独立横封面 or a native topic', t => {
  const f = fixture(t);
  const base = {article_title: '抖音标题', video_description: '抖音简介', tags: ['AI热点'],
    video_cover_path: f.cover};
  // 缺独立横封面
  assert.throws(() => readVideoPublicationFields({...base}, 'douyin'), /缺少独立的横封面文件/);
  // 横竖封面是同一张
  assert.throws(() => readVideoPublicationFields({...base,
    video_landscape_cover_path: f.cover,
    video_landscape_cover_sha256: crypto.createHash('sha256').update(fs.readFileSync(f.cover)).digest('hex')},
  'douyin'), /横竖封面不能是同一张图/);
  // 有双封面但没有话题
  const landscape = path.join(f.dir, 'landscape.png');
  fs.writeFileSync(landscape, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(48, 7)]));
  const landscapeSha = crypto.createHash('sha256').update(fs.readFileSync(landscape)).digest('hex');
  assert.throws(() => readVideoPublicationFields({...base, tags: [], video_landscape_cover_path: landscape,
    video_landscape_cover_sha256: landscapeSha}, 'douyin'), /必须至少带 1 个原生话题/);
  // 三项齐全才放行，且横封面必须与任务快照一致
  const ok = readVideoPublicationFields({...base, video_landscape_cover_path: landscape,
    video_landscape_cover_sha256: landscapeSha}, 'douyin');
  assert.equal(ok.landscapeCover.sha256, landscapeSha);
  assert.equal(ok.tags.length, 1);
  assert.throws(() => readVideoPublicationFields({...base, video_landscape_cover_path: landscape,
    video_landscape_cover_sha256: 'f'.repeat(64)}, 'douyin'), /横竖封面文件与任务快照不一致/);
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigeo-video-fields-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const video = path.join(dir, 'video.mp4'), cover = path.join(dir, 'cover.png');
  fs.writeFileSync(video, 'same-video-source-bytes');
  fs.writeFileSync(cover, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32)]));
  const job = {record_id: 400, user_id: 27, payload: {source_article_id: 300, publish_account_id: 112,
    article_title: 'B站自己的标题', title: '共用标题不应覆盖', video_description: '平台自己的简介', content: '共用正文不应覆盖',
    tags: ['AI热点', 'Anthropic'], video_cover_path: cover, ai_generated: true, video_category: ['科技', '人工智能']}};
  return {dir, video, cover, job, asset: {path: video, size: fs.statSync(video).size}};
}

test('each native video uses its frozen platform title, description, tags, cover and factual declaration', t => {
  const f = fixture(t), fields = readVideoPublicationFields(f.job.payload, 'bilibili');
  assert.equal(fields.title, 'B站自己的标题');
  assert.equal(fields.description, '平台自己的简介');
  assert.deepEqual(fields.tags, ['AI热点', 'Anthropic']);
  assert.equal(fields.cover.path, f.cover);
  assert.match(fields.cover.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(fields.category, ['科技', '人工智能']);
  assert.equal(fields.aiGenerated, true);
  assert.equal(readVideoPublicationFields({...f.job.payload, ai_generated: false}, 'bilibili').aiGenerated, false);
});

test('missing platform description can be intentionally empty; invalid tags and non-image cover stop before browser use', t => {
  const f = fixture(t);
  assert.equal(readVideoPublicationFields({...f.job.payload, video_description: ''}, 'bilibili').description, '');
  for (const tags of ['AI热点', ['AI热点', 'AI热点'], ['bad\nline'], [{}], ['']]) {
    assert.throws(() => readVideoPublicationFields({...f.job.payload, tags}, 'bilibili'));
  }
  assert.throws(() => readVideoPublicationFields({...f.job.payload, video_cover_path: f.video}, 'bilibili'), /图片/);
  assert.throws(() => readVideoPublicationFields({...f.job.payload, video_cover_path: 'relative.png'}, 'bilibili'), /绝对路径/);
  assert.throws(() => readVideoPublicationFields({...f.job.payload, ai_generated: 'yes'}, 'bilibili'), /布尔/);
});

test('preparation binding rejects changed video, cover, platform variant, native fields, source or account', async t => {
  const f = fixture(t);
  const binding = (job = f.job) => videoPreparationBinding(job, 'bilibili', f.asset, readVideoPublicationFields(job.payload, 'bilibili'));
  const original = await binding();
  assert.doesNotThrow(() => assertVideoPreparationBinding(original, original));
  for (const mutation of [{record_id: 401}, {user_id: 28}, {payload: {...f.job.payload, source_article_id: 301}},
    {payload: {...f.job.payload, publish_account_id: 113}}, {payload: {...f.job.payload, article_title: '不同标题'}},
    {payload: {...f.job.payload, video_description: '不同简介'}}, {payload: {...f.job.payload, tags: ['另一个标签']}},
    {payload: {...f.job.payload, ai_generated: false}}, {payload: {...f.job.payload, source_video_variant_sha256: 'a'.repeat(64)}}]) {
    const changed = await binding({...f.job, ...mutation});
    assert.throws(() => assertVideoPreparationBinding(original, changed), /不一致/);
  }
  fs.appendFileSync(f.video, 'changed');
  const changedVideo = await binding();
  assert.throws(() => assertVideoPreparationBinding(original, changedVideo), /不一致/);
  fs.writeFileSync(f.video, 'same-video-source-bytes');
  fs.appendFileSync(f.cover, 'changed');
  const changedCover = await binding();
  assert.throws(() => assertVideoPreparationBinding(original, changedCover), /不一致/);
});

test('private persistent prepare record is atomic, task-scoped and refuses absent bindings', async t => {
  const f = fixture(t), fields = readVideoPublicationFields(f.job.payload, 'bilibili');
  const binding = await videoPreparationBinding(f.job, 'bilibili', f.asset, fields);
  const file = videoPreparationFile(path.join(f.dir, 'one-preview'), binding);
  assert.equal(file, videoPreparationFile(path.join(f.dir, 'other-publish'), binding));
  assert.equal(videoPreparationFile(f.dir, {...binding, record_id: 0}), '');
  assert.equal(readVideoPreparation(file, binding), null);
  const proof = {version: 1, nonce: 'current-task-marker', tab_id: 1200, phase: 'uploaded', binding};
  saveVideoPreparation(file, proof);
  assert.deepEqual(readVideoPreparation(file, binding), proof);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
  assert.throws(() => readVideoPreparation(file, {...binding, publish_account_id: 113}), /不一致/);
});

test('saved video and selected platform cover fingerprints reject changed local bytes before upload', async t => {
  const f = fixture(t);
  const coverImage = `data:image/png;base64,${fs.readFileSync(f.cover).toString('base64')}`;
  f.job.payload.cover_image = coverImage;
  f.job.payload.video_sha256 = crypto.createHash('sha256').update(fs.readFileSync(f.video)).digest('hex');
  const fields = readVideoPublicationFields(f.job.payload, 'bilibili');
  await videoPreparationBinding(f.job, 'bilibili', f.asset, fields);
  fs.appendFileSync(f.video, 'changed source');
  await assert.rejects(videoPreparationBinding(f.job, 'bilibili', f.asset, fields), /成品指纹不一致/);
  fs.appendFileSync(f.cover, 'changed selected cover');
  assert.throws(() => readVideoPublicationFields(f.job.payload, 'bilibili'), /平台封面不一致/);
});

test('native field dispatch forwards the actual platform fields and prepare checkpoint options', async t => {
  const native = require('../src/bilibili-video-native');
  const original = native.prepareBilibiliVideoNativeFields;
  t.after(() => {native.prepareBilibiliVideoNativeFields = original;});
  const page = {fixture: true}, fields = {tags: ['AI'], aiGenerated: true}, options = {previous: {cover: {phase: 'selected_file'}}};
  native.prepareBilibiliVideoNativeFields = async (...args) => {
    assert.deepEqual(args, [page, fields, options]);
    return {ok: false, message: 'native checkpoint'};
  };
  assert.deepEqual(await prepareNativeVideoFields(page, 'bilibili', fields, options), {ok: false, message: 'native checkpoint'});
});
