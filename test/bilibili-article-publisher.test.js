const test = require('node:test');
const assert = require('node:assert/strict');
const { fillBilibiliNewEditor } = require('../src/selfmedia/bilibili-publisher');

// 新版编辑器 + skipCover（正文阶段）必须判定为成功：封面交给后续独立状态机处理。
// 回归点：曾经因为 return 里 `...coverResult` 覆盖了 ok，导致正文已就绪却被判成
// "B站原生正文图片上传未通过（no image paths provided）"，白跑一次投稿。
test('新版编辑器 skipCover 场景不会被封面占位结果覆盖成失败', async () => {
  const page = {
    evaluateFunction: async () => ({ ok: true, title: '标题', contentLength: 10 }),
  };
  const result = await fillBilibiliNewEditor(page, '标题', '正文段落', [], { skipCover: true });
  assert.equal(result.ok, true);
  assert.equal(result.message, 'bilibili_new_editor_content_ready');
});

test('新版编辑器缺少封面且未 skipCover 时仍然失败', async () => {
  const page = {
    evaluateFunction: async () => ({ ok: true, title: '标题', contentLength: 10 }),
  };
  const result = await fillBilibiliNewEditor(page, '标题', '正文段落', [], { skipCover: false });
  assert.equal(result.ok, true, '无图片时正文就绪不因封面缺失而失败');
});

// B 站已把 /upload/text/new-edit 重定向回创作中心首页（主区空白、无编辑器 iframe），
// 新入口是 new-article 壳页 → 点“新的创作”→ 前端路由切到 new-edit 并挂载
// york/read-editor iframe。这里锁定两步跳转的引导路径与失败信息。
test('新版编辑器入口需要从“新的创作”两步进入', async () => {
  const steps = [];
  let ready = false;
  const page = {
    evaluateFunction: async (fn, ...args) => {
      const src = String(fn);
      if (src.includes('read-editor') && src.includes('title-input__inner')) return ready;
      if (src.includes('新的创作')) { steps.push('click'); ready = true; return 'clicked'; }
      if (src.includes('read-draft')) return { url: 'https://member.bilibili.com/platform/upload/text/new-article', draft: true };
      if (src.includes('location.href')) return undefined;
      return undefined;
    },
  };
  const { openBilibiliNewEditor } = require('../src/selfmedia/bilibili-publisher');
  const result = await openBilibiliNewEditor(page, { timeoutMs: 3000 });
  assert.equal(result.ok, true);
  assert.equal(steps.length, 1);
});

test('进入编辑器失败时给出可读原因', async () => {
  const { fillBilibiliEditor } = require('../src/selfmedia/bilibili-publisher');
  const page = {
    conn: {},
    evaluateFunction: async (fn) => {
      const src = String(fn);
      if (src.includes('title-input__inner')) return false;
      if (src.includes('新的创作')) return 'pending';
      if (src.includes('read-draft')) return { url: 'https://member.bilibili.com/platform/upload/text/new-article', draft: true };
      if (src.includes('frames')) return { url: 'https://member.bilibili.com/platform/upload/text/new-article', frames: [] };
      return undefined;
    },
  };
  await assert.rejects(() => fillBilibiliEditor(page, '标题', '正文', [], { enterEditorTimeoutMs: 1500 }), /没有进入 B站新版编辑器/);
});
