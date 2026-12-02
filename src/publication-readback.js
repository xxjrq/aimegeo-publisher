const https = require('https');
const path = require('path');
const fs = require('fs/promises');
const crypto = require('crypto');
const {getEnvironmentControl} = require('./environment-client');
const {openPage, connectTargetPage} = require('./cdp-client');
const bridge = require('./easy-webbridge-client');
const {publicArticleURL} = require('./selfmedia-publication-policy');
const {__test: {assertPublisherIdentity, csdnMarkdownBodyText}} = require('./publish-service');
const clean = value => String(value || '').replace(/\s+/g, '').toLowerCase();
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function decodeHTML(value) {
  return String(value || '').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, v) => Number(v) <= 0x10ffff ? String.fromCodePoint(Number(v)) : '')
    .replace(/&#x([a-f\d]+);/gi, (_, v) => parseInt(v, 16) <= 0x10ffff ? String.fromCodePoint(parseInt(v, 16)) : '');
}
function textHTML(value) {
  return decodeHTML(String(value || '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<[^>]*>/g, ''));
}
function articleBodyHTML(html) {
  const start = /<([a-z][\w:-]*)\b[^>]*\bid=["']content_views["'][^>]*>/i.exec(html);
  if (!start) return '';
  const begin = start.index + start[0].length;
  const tags = new RegExp(`<\\/?${start[1]}\\b[^>]*>`, 'gi');
  tags.lastIndex = begin;
  let depth = 1, item;
  while ((item = tags.exec(html))) {
    if (item[0].startsWith('</')) depth--; else if (!item[0].endsWith('/>')) depth++;
    if (!depth) return html.slice(begin, item.index);
  }
  return '';
}
function assessPublicHTML(html, expected) {
  const title = textHTML(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i)?.[1]);
  const bodyHTML = articleBodyHTML(html);
  const hasArticleBody = Boolean(bodyHTML);
  const titleMatched = clean(title) === clean(expected.title);
  const expectedBody = csdnMarkdownBodyText(expected.markdown, expected.title);
  const bodyMatched = hasArticleBody && clean(expectedBody).length > 20 && clean(textHTML(bodyHTML)).includes(clean(expectedBody));
  const bodyImages = [...bodyHTML.matchAll(/<img\b[^>]*(?:src|data-src)=["']([^"']+)["'][^>]*>/gi)]
    .map(item => decodeHTML(item[1])).filter(value => /^https:\/\/[^/]*csdnimg\.cn\//i.test(value));
  const removed = /文章已被删除|文章不存在|内容审核中|该内容暂时无法访问|访问过于频繁|安全验证/.test(textHTML(html));
  return {titleMatched: titleMatched && !removed, bodyMatched: bodyMatched && !removed,
    bodyImages, html_sha256: sha(Buffer.from(html)), article_body_seen: hasArticleBody};
}

// Intentionally no cookies, Authorization, redirect following, proxy, or browser session.
function getAnonymousHTML(url, signal) {
  if (!publicArticleURL(url)) throw new Error('公开文章地址无效');
  return new Promise((resolve, reject) => {
    const req = https.get(url, {headers: {'User-Agent': 'Mozilla/5.0 aimeGeo-public-readback', Accept: 'text/html'}, signal}, res => {
      if (res.statusCode !== 200 || !/text\/html/i.test(String(res.headers['content-type'] || ''))) {res.resume(); reject(new Error(`公开页尚不可访问（${res.statusCode}）`)); return;}
      let size = 0; const chunks = [];
      res.on('data', chunk => {size += chunk.length; if (size > 6 * 1024 * 1024) req.destroy(new Error('公开页超出读取上限')); else chunks.push(chunk);});
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))); res.on('error', reject);
    });
    req.setTimeout(20000, () => req.destroy(new Error('匿名公开页读取超时'))); req.on('error', reject);
  });
}
function imageIdentity(value) {
  try {const u = new URL(value); return u.protocol === 'https:' ? `${u.hostname}${u.pathname.split('!')[0]}` : '';} catch {return '';}
}

// Read the same native rows the account holder sees. CSDN's list API requires
// platform-owned request authentication; never copy it or synthesize headers.
function readCsdnManagementDOM(expectedId, title) {
  const normalize = value => String(value || '').replace(/\s+/g, '').toLowerCase();
  const rows = Array.from(document.querySelectorAll('.article-list-item-mp')).map(row => {
    const titleNode = row.querySelector('.article-list-item-txt');
    const links = Array.from(row.querySelectorAll('a[href]'));
    const publicLink = links.find(link => /^https:\/\/blog\.csdn\.net\/[^/]+\/article\/details\/\d+$/.test(link.href));
    const editLink = links.find(link => /[?&]articleId=\d+/.test(link.href));
    const articleId = publicLink?.href.match(/\/article\/details\/(\d+)/)?.[1]
      || editLink?.href.match(/[?&]articleId=(\d+)/)?.[1] || '';
    const coverNode = row.querySelector('.list-item-mp-left');
    const background = coverNode ? getComputedStyle(coverNode).backgroundImage : '';
    const cover = background?.match(/url\(["']?(https:\/\/[^"')]+)["']?\)/)?.[1] || '';
    return {articleId, title: titleNode?.textContent?.trim() || '', url: publicLink?.href || '',
      covers: cover ? [cover] : [],
      management_source: 'native_dom'};
  });
  const matches = rows.filter(row => normalize(row.title) === normalize(title) && row.articleId
    && (!expectedId || row.articleId === String(expectedId)));
  const next = document.querySelector('.el_mcm-pagination button.btn-next[aria-label="下一页"]');
  if (matches.length !== 1) return {found: false, ambiguous: matches.length > 1, row_count: rows.length,
    has_next: Boolean(next && !next.disabled && next.getAttribute('aria-disabled') !== 'true')};
  return {found: true, ...matches[0]};
}

function pendingPublicationReceipt(previous = {}) {
  const state = String(previous.publication_status || previous.status || '').toLowerCase();
  const unknown = previous.submission_uncertain === true
    || ['unknown', 'submission_unknown', 'submitted_unknown', 'needs_user_action'].includes(state);
  const acknowledged = !unknown && (['submitted', 'under_review', 'published', 'published_verified'].includes(state)
    || Boolean(previous.platform_article_id));
  return {success: acknowledged, status: acknowledged ? 'submitted' : 'submission_unknown',
    publication_status: acknowledged ? 'submitted' : 'submission_unknown',
    workflow_publication_status: acknowledged ? 'under_review' : 'submission_unknown',
    submission_uncertain: !acknowledged, receipt_pending: true, next_check_after_ms: 60000,
    public_readback_verified: false, anonymous_public_readback: false,
    native_cover_verified: false, management_verified: false, title_matched: false, body_matched: false,
    account_matched: false, no_resubmit: true, submit_count: 0, observed_at: new Date().toISOString()};
}

async function readPublication(built, previous, context) {
  const p = built.payload || {};
  const platform = String(p.platform || '').toLowerCase();
  const pending = pendingPublicationReceipt(previous);
  if (platform !== 'csdn') return {...pending, message: '该平台只读公开核验尚未支持，保留原提交且不重投'};
  if (p.content_type !== 'article') return {...pending, message: '此只读核验仅接受制作时保存的文章类型'};
  context.signal?.throwIfAborted(); await context.assertLease();
  const control = await (context.getPublicationControl || getEnvironmentControl)(p);
  let page;
  const evidenceRoot = context.publicationEvidenceRoot || (context.localAssetLayout?.imageRoot
    ? path.join(context.localAssetLayout.imageRoot, 'publication-evidence') : '');
  if (!evidenceRoot) throw new Error('公开核验的私有证据目录未初始化');
  const dir = path.join(evidenceRoot, `job-${Number(built.id)}`);
  await fs.mkdir(dir, {recursive: true, mode: 0o700});
  try {
    const target = await (context.openPublicationPage || openPage)(control.http, 'https://mp.csdn.net/mp_blog/manage/article');
    page = await (context.connectPublicationPage || connectTargetPage)(control.http, target, 15000);
    page.abortSignal = context.signal;
    await (context.waitPublicationPage || (ms => new Promise(resolve => setTimeout(resolve, ms))))(2500);
    const landing = await (context.readPublicationLanding || (currentPage => currentPage.evaluateFunction(() => ({
      url: location.href, notFound: /404|页面不存在|页面未找到/.test(document.title || '')
        || /^\s*(?:404|页面不存在)/.test(document.body?.innerText || '')
    }))))(page);
    let validLanding = false;
    try { const url = new URL(landing?.url);
      validLanding = url.protocol === 'https:' && url.hostname === 'mp.csdn.net' && url.pathname === '/mp_blog/manage/article' && landing.notFound !== true;
    } catch {}
    if (!validLanding) return {...pending, message: 'CSDN内容管理入口未正确打开，未查询也不会重投'};
    await (context.assertPublicationIdentity || assertPublisherIdentity)(page, platform, p);
    context.signal?.throwIfAborted(); await context.assertLease();
    const knownId = String(previous.platform_article_id || previous.platform_item_id || '');
    let row;
    const wait = context.waitPublicationPage || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    for (let pageNumber = 0; pageNumber < 3; pageNumber++) {
      for (let attempt = 0; attempt < 5; attempt++) {
        context.signal?.throwIfAborted();
        row = await page.evaluateFunction(readCsdnManagementDOM, knownId, p.article_title || p.title);
        if (row.found || row.row_count || row.ambiguous) break;
        await wait(500);
      }
      if (row.found || row.ambiguous || !row.has_next) break;
      await context.assertLease();
      const moved = await page.evaluateFunction(() => {
        const next = document.querySelector('.el_mcm-pagination button.btn-next[aria-label="下一页"]');
        if (!next || next.disabled || next.getAttribute('aria-disabled') === 'true') return false;
        next.click(); return true;
      });
      if (!moved) break;
      await wait(1000);
    }
    await page.screenshot(path.join(dir, 'management-readback.png'));
    if (!row?.found) return {...pending, message: row?.ambiguous ? '管理列表出现同名稿件，需核对原稿ID，禁止重投' : '管理列表尚未定位原提交，等待只读复查'};
    const username = String(p.username || p.platform_user_key || '').trim();
    let url = publicArticleURL(row.url || previous.public_url || previous.publishURL || '');
    if (!url && /^[a-zA-Z\d_-]+$/.test(username) && /^\d+$/.test(row.articleId)) url = `https://blog.csdn.net/${username}/article/details/${row.articleId}`;
    if (!url || new URL(url).pathname.split('/')[1].toLowerCase() !== username.toLowerCase()
      || !url.endsWith(`/article/details/${row.articleId}`)) return {...pending, management_verified: true, message: '公开链接与绑定账号或原稿ID不一致'};
    let html;
    try { html = await (context.getAnonymousPublicationHTML || getAnonymousHTML)(url, context.signal); }
    catch (error) {return {...pending, management_verified: true, account_matched: true, platform_article_id: row.articleId,
      public_url: url, message: error.message};}
    context.signal?.throwIfAborted(); await context.assertLease();
    const assessment = assessPublicHTML(html, {title: p.article_title || p.title, markdown: p.content_markdown || p.content});
    const originalCover = previous.native_cover_verification || {};
    const nativeURL = originalCover.native_url || originalCover.src || '';
    const sourceCover = (previous.cover_assets || []).find(ref => (ref.role || ref.kind) === 'cover_horizontal');
    const nativeVerified = previous.native_cover_verified === true && sourceCover
      && originalCover.sha256 === sourceCover.sha256 && Number(originalCover.asset_id) === Number(sourceCover.asset_id || sourceCover.id)
      && row.covers.some(value => imageIdentity(value) && imageIdentity(value) === imageIdentity(nativeURL));
    const hasBodyImages = !(p.content_images || []).length || assessment.bodyImages.length > 0;
    const verified = assessment.titleMatched && assessment.bodyMatched && nativeVerified && hasBodyImages;
    const observedAt = new Date().toISOString();
    const evidence = {observed_at: observedAt, public_url: url, platform_article_id: row.articleId,
      article_id: Number(p.source_article_id), publish_account_id: Number(p.publish_account_id),
      html_sha256: assessment.html_sha256, title_matched: assessment.titleMatched, body_matched: assessment.bodyMatched,
      account_matched: true, anonymous: true, management_matched: true, verified};
    await fs.writeFile(path.join(dir, 'public-readback.json'), JSON.stringify(evidence), {mode: 0o600});
    return {...pending, status: verified ? 'published' : 'submitted', publication_status: verified ? 'published' : 'submitted',
      workflow_publication_status: verified ? 'published_verified' : 'under_review',
      public_url: url, platform_article_id: row.articleId, public_readback_verified: verified,
      anonymous_public_readback: true, management_verified: true, account_matched: true,
      title_matched: assessment.titleMatched, body_matched: assessment.bodyMatched,
      native_cover_verified: Boolean(nativeVerified), native_cover_verification: {...originalCover, verified: Boolean(nativeVerified),
        observed_at: observedAt, platform_article_id: row.articleId, publish_account_id: Number(p.publish_account_id),
        native_url: nativeURL, body_images_verified: hasBodyImages}, public_verification: evidence,
      observed_at: observedAt, message: verified ? '原稿管理记录、匿名公开全文及原生封面核验通过' : '原稿仍待公开正文或封面核验，禁止再次提交'};
  } finally {
    try {await page?.close();} catch {}
    try {if (bridge.isControlUri(control.http)) await (context.closePublicationSession || bridge.closeSession)(control.http);} catch (error) {
      context.onEvent?.('job:cleanup-warning', {id: built.id, message: '只读核验任务页清理未完成'});
    }
  }
}
module.exports = {readPublication, pendingPublicationReceipt, assessPublicHTML, getAnonymousHTML, readCsdnManagementDOM};
