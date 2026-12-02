'use strict';

const crypto = require('node:crypto');
const { snapshotNativeBlocks } = require('./native-layout-blocks');

// Reads only. The source template is inert and the native body must be unique.
// Called through the existing Easy WebBridge page adapter, never a second browser.
function readToutiaoNativeLayout(input, snapshot) {
  const source = document.createElement('template');
  source.innerHTML = input.bodyHTML;
  const first = source.content.firstElementChild;
  const compact = text => String(text || '').replace(/\s+/gu, '');
  if (first?.tagName === 'H1' && compact(first.textContent) === compact(input.title)) first.remove();
  const expected = snapshot(source.content, {tables:true});
  let roots = [], titles = [];
  if (input.phase === 'editor') {
    roots = [...document.querySelectorAll('.ProseMirror[contenteditable="true"]')];
    titles = [...document.querySelectorAll('textarea[placeholder*="请输入文章标题"]')].map(el => el.value);
  } else if (input.phase === 'mobile_preview') {
    // This is the first-party native article preview, not the editor or a page avatar.
    const docs = [];
    for (const frame of document.querySelectorAll('iframe')) {
      try {
        const url = new URL(frame.getAttribute('src') || '', location.href);
        if (url.origin === 'https://mp.toutiao.com' && url.pathname === '/feoffline/mp-article-preview/graphic'
            && frame.contentDocument) docs.push(frame.contentDocument);
      } catch { /* Cross-origin/inaccessible previews fail closed. */ }
    }
    // The standalone native preview can render the same verified body at top level.
    if (location.origin === 'https://mp.toutiao.com' && location.pathname === '/feoffline/mp-article-preview/graphic') docs.push(document);
    for (const doc of docs) {
      const bodies = [...doc.querySelectorAll('.article-content')];
      roots.push(...bodies);
      if (bodies.length) titles.push(...[...doc.querySelectorAll('h1')].filter(el => !bodies.some(body => body.contains(el))).map(el => el.textContent.trim()));
    }
  }
  return {
    phase: input.phase, expected, native: roots.length === 1 ? snapshot(roots[0], {tables:true}) : null,
    rootCount: roots.length, titleCount: titles.length, title: titles.length === 1 ? titles[0] : '',
  };
}

function buildToutiaoLayoutExpression(input) {
  if (!input || typeof input.bodyHTML !== 'string' || !input.bodyHTML.trim()
      || Buffer.byteLength(input.bodyHTML) > 200 * 1024 || typeof input.title !== 'string' || !input.title.trim()
      || !['editor', 'mobile_preview'].includes(input.phase)) throw new Error('头条排版计划缺失或无效');
  return `(${readToutiaoNativeLayout.toString()})(${JSON.stringify(input)}, ${snapshotNativeBlocks.toString()})`;
}

function evaluateToutiaoLayout(input, observation) {
  const failures = [];
  const types = new Set(['heading', 'paragraph', 'list_item', 'quote', 'code', 'table']);
  const valid = body => body && Array.isArray(body.blocks) && body.blocks.length > 0
    && body.blocks.every(block => block && types.has(block.type) && typeof block.text === 'string' && block.text.trim()
      && (block.type !== 'table' || Array.isArray(block.rows) && block.rows.length > 0 && Array.isArray(block.rows[0]) && block.rows[0].length > 0
        && block.rows.every(row => Array.isArray(row) && row.length === block.rows[0].length && row.every(cell => typeof cell === 'string'))))
    && Array.isArray(body.unsupported) && body.unsupported.length === 0;
  if (!valid(observation?.expected)) failures.push('source_body_not_mapped');
  const expected = Array.isArray(observation?.expected?.blocks) ? observation.expected.blocks : [];
  // Long-article publication requires actual subheadings and separate paragraphs.
  // These are our editorial rules, not a claimed platform limit.
  if (expected.filter(b => b?.type === 'heading').length < 1) failures.push('source_subheadings_missing');
  if (expected.filter(b => b?.type === 'paragraph').length < 2) failures.push('source_paragraphs_missing');
  if (observation?.rootCount !== 1 || !valid(observation?.native)) failures.push('native_body_missing_or_ambiguous');
  if (observation?.phase !== input?.phase || observation?.titleCount !== 1 || observation?.title !== input?.title) failures.push('native_title_or_phase_mismatch');
  const actual = Array.isArray(observation?.native?.blocks) ? observation.native.blocks : [];
  if (expected.length !== actual.length) failures.push('body_block_count_mismatch');
  for (let i = 0; i < expected.length; i++) {
    const block = expected[i];
    const normalize = block?.type === 'code'
      ? text => String(text || '').replace(/\r\n?/g, '\n').trimEnd()
      : text => String(text || '').replace(/\s+/gu, '');
    if (block?.type === 'table') {
      const rows = block.rows, nativeRows = actual[i]?.rows;
      if (actual[i]?.type !== 'table' || !Array.isArray(rows) || !Array.isArray(nativeRows) || rows.length !== nativeRows.length
        || rows.some((row, rowIndex) => !Array.isArray(row) || !Array.isArray(nativeRows[rowIndex]) || row.length !== nativeRows[rowIndex].length
          || row.some((cell, cellIndex) => normalize(cell) !== normalize(nativeRows[rowIndex][cellIndex])))) failures.push(`block_${i + 1}_table_grid_or_cell_mismatch`);
    } else if (!block || actual[i]?.type !== block.type || normalize(actual[i]?.text) !== normalize(block.text)) failures.push(`block_${i + 1}_structure_or_text_mismatch`);
  }
  return {
    ok: failures.length === 0, status: failures.length ? 'format_failed' : 'layout_verified',
    publicationAllowed: false, phase: input.phase,
    sourceHTMLSha256: crypto.createHash('sha256').update(input.bodyHTML).digest('hex'),
    counts: { headings: actual.filter(b => b?.type === 'heading').length, paragraphs: actual.filter(b => b?.type === 'paragraph').length,
      listItems: actual.filter(b => b?.type === 'list_item').length, tables: actual.filter(b => b?.type === 'table').length, bodyBlocks: actual.length },
    failures, message: failures.length ? `头条原生排版未通过：${failures.join('、')}` : '',
  };
}

async function captureToutiaoLayout(page, input, phase, options = {}) {
  const request = { ...input, phase };
  const expression = buildToutiaoLayoutExpression(request);
  const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(0, options.timeoutMs) : 5000;
  const intervalMs = Number.isFinite(options.intervalMs) ? Math.max(1, options.intervalMs) : 250;
  const now = options.now || Date.now;
  const wait = options.wait || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const deadline = now() + timeoutMs;
  let observation;
  do {
    // This retries only the same read-only DOM expression. It never interacts with
    // the page, and an incomplete/transient rendering can never weaken the matcher.
    observation = await page.evaluate(expression);
    const result = evaluateToutiaoLayout(request, observation);
    if (result.ok || now() >= deadline) return { ...result, observedAt: new Date().toISOString() };
    await wait(Math.min(intervalMs, Math.max(0, deadline - now())));
  } while (now() <= deadline);
  return { ...evaluateToutiaoLayout(request, observation), observedAt: new Date().toISOString() };
}

async function requireToutiaoLayoutBeforeSubmit(page, input, beforeSubmit, captureOptions) {
  const result = await captureToutiaoLayout(page, input, 'mobile_preview', captureOptions);
  if (!result.ok) {
    const error = new Error(result.message);
    error.layout = result;
    throw error;
  }
  await beforeSubmit?.();
  return result;
}

module.exports = { readToutiaoNativeLayout, buildToutiaoLayoutExpression, evaluateToutiaoLayout, captureToutiaoLayout, requireToutiaoLayoutBeforeSubmit };
