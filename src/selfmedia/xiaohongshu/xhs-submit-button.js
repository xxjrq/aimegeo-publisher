const FINAL_BUTTON_LABELS = new Set(['发布', '立即发布', '确认发布']);

// Locate the native final button (including a closed shadow tree), resolve that
// exact DOM node, then invoke its own handler once. No coordinate or host click.
async function clickXhsSubmitOnce(page, options = {}) {
  await page.evaluateFunction(() => window.scrollTo(0, document.body.scrollHeight));
  const {root} = await page.send('DOM.getDocument', {depth: -1, pierce: true});
  const children = node => [...(node.children || []), ...(node.shadowRoots || [])];
  const text = node => [node.nodeValue || '', ...children(node).map(text)].join('');
  const buttons = [];
  const hosts = new Set();
  function find(node, host = null) {
    const attrs = attrsOf(node);
    const currentHost = String(node.nodeName).toLowerCase() === 'xhs-publish-btn' ? node : host;
    if (currentHost) hosts.add(currentHost);
    const label = text(node).trim();
    if (currentHost && node.nodeName === 'BUTTON' && !('disabled' in attrs) && FINAL_BUTTON_LABELS.has(label)) {
      buttons.push({button: node, host: currentHost, label});
    }
    for (const child of children(node)) find(child, currentHost);
  }
  find(root);
  if (buttons.length !== 1 || hosts.size !== 1) {
    return {clicked: false, attempted: false, message: '未找到唯一可验证的原生最终发布按钮及其唯一组件'};
  }
  const {button, host, label} = buttons[0];
  if (attrsOf(host)['submit-disabled'] === 'true') {
    return {clicked: false, attempted: false, message: '原生最终发布按钮当前禁用'};
  }

  // Resolve before the durable submit intent. This operation is read-only and
  // binds the later call to the exact button discovered above.
  const resolved = await page.send('DOM.resolveNode', {nodeId: button.nodeId});
  const objectId = resolved?.object?.objectId;
  if (!objectId) return {clicked: false, attempted: false, message: '无法解析原生最终发布按钮'};

  try {
    await options.beforeSubmit?.();
    if (options.signal?.aborted) throw options.signal.reason || new Error('任务已取消');
    let response;
    try {
      response = await page.send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: `function () {
          const text = (this.innerText || this.textContent || '').trim();
          const root = this.getRootNode();
          const host = root && root.host;
          if (this.tagName !== 'BUTTON') return {clicked:false, reason:'button_tag_changed'};
          if (this.disabled) return {clicked:false, reason:'button_disabled'};
          if (!['发布','立即发布','确认发布'].includes(text)) return {clicked:false, reason:'button_text_changed'};
          if (!host || host.tagName !== 'XHS-PUBLISH-BTN') return {clicked:false, reason:'host_changed'};
          if (host.getAttribute('submit-disabled') === 'true') return {clicked:false, reason:'host_disabled'};
          this.click();
          return {clicked:true, buttonText:text};
        }`,
        returnByValue: true,
        awaitPromise: false
      });
    } catch (error) {
      error.xhsFinalClickAttempted = true;
      error.xhsButtonText = label;
      error.xhsSubmitCount = 1;
      error.xhsFinalClickEvidence = safeFinalClickEvidence(error);
      throw error;
    }
    if (response?.exceptionDetails) {
      const error = new Error(response.exceptionDetails.text || response.exceptionDetails.exception?.description || '原生发布按钮调用失败');
      error.xhsFinalClickAttempted = true;
      error.xhsButtonText = label;
      error.xhsSubmitCount = 1;
      error.xhsFinalClickEvidence = safeFinalClickEvidence(error);
      throw error;
    }
    const result = response?.result?.value;
    if (!result?.clicked) {
      return {clicked: false, attempted: true, message: `最终发布按钮状态发生变化，拒绝点击（${result?.reason || 'unknown'}）`,
        buttonText: label, submitCount: 0};
    }
    return {clicked: true, attempted: true, buttonText: result.buttonText, via: 'CDP resolved native button handler', submitCount: 1};
  } finally {
    await page.send('Runtime.releaseObject', {objectId}).catch(() => undefined);
  }
}

function safeFinalClickEvidence(error = {}) {
  const safeToken = (value, fallback = '') => {
    const token = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
    return /^[A-Za-z][A-Za-z0-9_.-]{0,47}$/.test(token) ? token : fallback;
  };
  const rawStatus = error.httpStatus ?? error.statusCode ?? error.status;
  const status = Number(rawStatus);
  const message = typeof error.message === 'string' ? error.message : '';
  return {
    phase: 'runtime_call_function_on',
    name: safeToken(error.name, 'Error'),
    code: safeToken(error.code),
    http_status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
    failure_kind: /^Browser connection closed(?:\b|:)/i.test(message) ? 'browser_connection_closed' : 'unknown'
  };
}

function attrsOf(node) {
  return Object.fromEntries(Array.from({length: (node.attributes || []).length / 2}, (_, i) => [node.attributes[i * 2], node.attributes[i * 2 + 1]]));
}

module.exports = {clickXhsSubmitOnce, safeFinalClickEvidence};
