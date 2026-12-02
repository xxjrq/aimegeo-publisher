// 账号记录里的浏览器环境字段历史上出现过多个名字，这里做唯一收敛。
// 优先级：easy_webbridge_browser_id > browser_id > browerid > environment_id > wb_id
// 前缀统一为 easybr-<环境ID>，environment_id 只作为兜底（它在个别老账号里和真实环境不一致）。

const HANDLE_PREFIX = 'easybr-';

function stripHandle(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return text.startsWith(HANDLE_PREFIX) ? text.slice(HANDLE_PREFIX.length) : text;
}

function handleOf(environmentId) {
  const id = stripHandle(environmentId);
  return id ? `${HANDLE_PREFIX}${id}` : '';
}

const ACCOUNT_BROWSER_FIELDS = [
  ['easy_webbridge_browser_id', 1],
  ['wb_id', 1], // 微博等老账号用 wb_id 存 WebBridge handle，与 easy_webbridge_browser_id 等价
  ['browser_id', 2],
  ['browerid', 3],
  ['environment_id', 4],
  ['env_id', 5],
];

// 返回账号绑定的浏览器环境；同时给出所有出现过的环境值，便于暴露字段分裂。
function resolveAccountBrowserId(account = {}) {
  const payload = account.payload && typeof account.payload === 'object' ? account.payload : account;
  const candidates = [];
  for (const [field, priority] of ACCOUNT_BROWSER_FIELDS) {
    const raw = payload?.[field];
    const id = stripHandle(raw);
    if (id) candidates.push({ field, priority, raw: String(raw).trim(), id, handle: handleOf(id) });
  }
  if (!candidates.length) return { browser_id: '', easy_webbridge_browser_id: '', environment_id: '', source: '', conflicts: [] };
  candidates.sort((left, right) => left.priority - right.priority);
  const chosen = candidates[0];
  const distinct = [...new Set(candidates.map(item => item.id))];
  return {
    browser_id: chosen.id,
    easy_webbridge_browser_id: chosen.handle,
    environment_id: chosen.id,
    source: chosen.field,
    conflicts: distinct.length > 1 ? candidates.map(item => ({ field: item.field, id: item.id })) : [],
  };
}

// 供环境控制复用：把账号里出现过的环境值都作为候选，避免因字段分裂选不中环境。
function accountEnvironmentCandidates(account = {}) {
  const payload = account.payload && typeof account.payload === 'object' ? account.payload : account;
  const ids = [];
  for (const [field] of ACCOUNT_BROWSER_FIELDS) {
    const id = stripHandle(payload?.[field]);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

module.exports = { resolveAccountBrowserId, accountEnvironmentCandidates, handleOf, stripHandle, HANDLE_PREFIX };
