// Shared by customer Node entry points. A platform acknowledgement is not public evidence.
const {normalizeCsdnUploadedImageURL, assertCsdnBodyUploadMapping} = require('./selfmedia/csdn-body-images');
const path = require('node:path');
const IN_FLIGHT = new Set(['submitted', 'submitted_unknown', 'submission_unknown', 'published', 'publishing', 'running', '审核中', '已提交', '已发布', '发布中']);
function executionKey(platform, accountId) {
  const raw = String(platform || '').trim().toLowerCase();
  const platforms = {toutiao:['头条','toutiao'],bilibili:['b站','bili','哔哩哔哩'],baijiahao:['百家','baijia'],xiaohongshu:['小红书','红书','xiaohongshu','xhs'],qiehao:['企鹅','qiehao','qq'],douyin:['抖音','douyin'],csdn:['csdn'],github:['github','gh'],gitee:['gitee','码云'],netease:['网易','netease','wangyi','163'],sohu:['搜狐','sohu'],zhihu:['知乎','zhihu'],juejin:['掘金','juejin'],cnblogs:['博客园','cnblogs'],weibo:['微博','weibo'],wechat:['微信','公众号','wechat','weixin']};
  const key=Object.keys(platforms).find(key=>key===raw || platforms[key].some(alias=>raw.includes(alias)));
  return `${key || raw}:${Number(accountId) || 0}`;
}
function explicitUnsubmittedFailure(value = {}) {
  const status=String(value.publication_status || value.status || '').toLowerCase();
  const stoppedAfterFailures=status==='needs_user_action'&&value.last_attempt_status==='failed'&&value.requires_user_action!==true
    &&value.submission_retry?.state==='manual_required'&&Number(value.submission_retry.failure_count)>3;
  return value.submit_count===0 && value.submission_uncertain===false && value.success!==true
    && (['failed','draft_saved','format_failed'].includes(status)||stoppedAfterFailures) && value.submitted!==true && value.accepted!==true
    && value.delivery_status!=='succeeded' && !value.public_url && !value.publish_url && !value.publishURL
    && !value.submitted_at && !value.first_submitted_at
    && (!value.submission_intent_at || value.confirmed_no_platform_submission===true || value.zero_click_confirmed===true);
}
function submissionAlreadyStarted(task = {}, scope = {}) {
  const p = task.payload || {};
  if (Number(scope.accountId) > 0 && p.publication_executions && typeof p.publication_executions === 'object') {
    const item = p.publication_executions[executionKey(scope.platform || p.platform, scope.accountId)];
    if (item && explicitUnsubmittedFailure(item)) return false;
    if (item) return IN_FLIGHT.has(String(item.publication_status || item.status || '').toLowerCase()) || Boolean(item.submission_intent_at || item.platform_article_id || item.submission_uncertain || item.no_resubmit);
    // Another account's result must not stop this account's first execution.
    if (Object.keys(p.publication_executions).length) return false;
  }
  if(explicitUnsubmittedFailure({...p,status:p.publication_status||task.status}))return false;
  return [task.status, p.publication_status, p.status].some(s => IN_FLIGHT.has(String(s || '').toLowerCase()))
    || Boolean(p.platform_article_id || p.platform_item_id || p.submission_intent_at || p.submission_uncertain || p.no_resubmit);
}
function publicArticleURL(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash || u.port) return '';
    if (u.hostname === 'baijiahao.baidu.com' && u.pathname === '/s' && /^\?id=\d{16,20}$/.test(u.search)) return u.href;
    if (u.hostname === 'weibo.com' && u.pathname === '/ttarticle/p/show' && /^\?id=\d{20,24}$/.test(u.search)) return u.href;
    if (u.search) return '';
    const allowed = (u.hostname === 'www.cnblogs.com' && /^\/[^/]+\/p\/\d+(?:\.html)?$/.test(u.pathname))
      || (u.hostname === 'zhuanlan.zhihu.com' && /^\/p\/\d+\/?$/.test(u.pathname))
      || (u.hostname === 'juejin.cn' && /^\/post\/\d+\/?$/.test(u.pathname))
      || (u.hostname === 'blog.csdn.net' && /^\/[^/]+\/article\/details\/\d+$/.test(u.pathname))
      || (u.hostname === 'www.bilibili.com' && /^\/(opus\/\d+|read\/cv\d+|video\/(BV[A-Za-z0-9]+|av\d+))\/?$/.test(u.pathname))
      || (u.hostname === 'www.douyin.com' && /^\/video\/\d+\/?$/.test(u.pathname))
      || (u.hostname === 'www.toutiao.com' && /^\/article\/\d+\/?$/.test(u.pathname))
      || (u.hostname === 'www.xiaohongshu.com' && /^\/explore\/[a-f\d]+\/?$/.test(u.pathname));
    return allowed ? u.href : '';
  } catch { return ''; }
}
function publicationChallenge(result){return result?.status==='needs_user_action'&&/请先登录|重新登录|安全验证|验证码|实名认证|登录失效|申诉|补充身份|补充认证|身份资料/.test(String(result.message||''));}
function classifyDispatchedPublication(result = {}, intentStarted = false) {
  const status = classifyPublication(result);
  if (status === 'submission_unknown') return status;
  if (result.success === false && result.submission_uncertain === false && result.native_rejection?.verified === true
    && result.native_rejection.accepted === false && result.native_rejection.submission_uncertain === false) return 'failed';
  const challenge=publicationChallenge(result);
  if(result.success===false&&intentStarted)return challenge?'needs_user_action':'submission_unknown';
  return status==='needs_user_action'&&!challenge?'failed':status;
}
function classifyPublication(result = {}) {
  const status = String(result.status || '').toLowerCase();
  if (result.dry_run === true || status === 'dry_run_ready') return 'dry_run_ready';
  if (result.publication_status === 'submission_unknown' || status === 'submission_unknown'
    || (result.receipt_pending === true && result.submission_uncertain === true)) return 'submission_unknown';
  if (result.success === false || status.includes('draft') || ['needs_user_action', 'failed', 'skipped'].includes(status)) return status || 'failed';
  const e = result.evidence || {};
  const truth = (...keys) => {
    for (const source of [result,e]) for (const key of keys) if (source[key] !== undefined) return source[key] === true;
    return false;
  };
  const publicVerified = truth('public_readback_verified','publicReadbackVerified');
  const managementSeen = truth('management_verified','management_seen','managementSeen');
  const titleMatched = truth('title_matched','titleMatched');
  const bodyMatched = truth('body_matched','bodyMatched');
  const accountMatched = truth('account_matched','identity_verified','accountMatched');
  const url = publicArticleURL(result.public_url || result.publicUrl || result.publishURL || result.publishUrl || result.publish_url || e.publicUrl);
  const anonymous = truth('anonymous_public_readback','anonymousPublicReadback');
  if (publicVerified && anonymous && managementSeen && titleMatched && bodyMatched && accountMatched && url) return 'published';
  if (result.success === true || ['published', 'submitted', 'submitted_unknown', 'succeeded'].includes(status)) return 'submitted';
  return 'failed';
}
function displayPublicationStatus(status) {
  return {published:'已发布',submitted:'已提交',draft_saved:'草稿',draft_only:'草稿',publishing:'发布中',needs_user_action:'待人工处理',submitted_unknown:'待核验',submission_unknown:'待核验',readback_required:'待核验',failed:'失败'}[status] || '待核验';
}
function normalizePreparationFailure(result,intentRequested){
  if(intentRequested||result?.success!==false||result.submission_uncertain===true||Number(result.submit_count||0)>0
    ||!(['format_failed','body_images_missing'].includes(result.status)
      ||result.status==='needs_user_action'&&result.submit_count===0&&!publicationChallenge(result)))return result;
  return {...result,status:'failed',failure_kind:'native_preparation',failure_code:result.failure_code||result.status,
    submit_count:0,submission_uncertain:false,no_resubmit:true,requires_user_action:false};
}
function normalizeLocalPreparationError(error,intentRequested){
  const local=error?.code==='publication_local_asset_preflight_failed'&&error.phase==='local_asset_validation';
  const nativeContent=error?.code==='baijiahao_native_content_not_ready'&&error.phase==='native_pre_submit_content'&&error.native_pre_submit_verified===true;
  if(intentRequested||!local&&!nativeContent)return null;
  return {success:false,status:'failed',message:error.message,failure_kind:'native_preparation',failure_code:error.code,
    submit_count:0,submission_uncertain:false,no_resubmit:true,requires_user_action:false};
}
function protectNativeOutcome(result,intentRequested){
  const rejected=result?.native_rejection?.verified===true&&result.native_rejection.accepted===false
    &&result.native_rejection.submission_uncertain===false&&result.submission_uncertain===false;
  return {...result,status:classifyDispatchedPublication(result,intentRequested),
    ...(publicationChallenge(result)&&result.requires_user_action!==false?{requires_user_action:true}:{}),
    ...(result.success===false&&intentRequested&&!rejected?{submission_uncertain:true,no_resubmit:true}:{})};
}
module.exports = { protectNativeOutcome,normalizePreparationFailure,normalizeLocalPreparationError,classifyDispatchedPublication, submissionAlreadyStarted, publicArticleURL, classifyPublication, executionKey, displayPublicationStatus, safePublicationResult, safeBridgeFailure };

function safeBridgeFailure(error) {
  if (!/^[a-z_]{1,40}$/.test(error?.bridgeAction || '')) return undefined;
  const value = {action: error.bridgeAction};
  if (/^[A-Za-z]+\.[A-Za-z]+$/.test(error.cdpMethod || '')) value.method = error.cdpMethod;
  if (['browser_disconnected', 'target_changed', 'timeout', 'command_failed'].includes(error.bridgeFailureKind)) value.kind = error.bridgeFailureKind;
  if (Number.isInteger(error.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599) value.http_status = error.httpStatus;
  return value;
}

function safePublicationResult(value) {
  const result = value && typeof value === 'object' ? value : {};
  const allowed = ['success','status','message','error','platform','platform_article_id','platformItemID','platform_item_id',
    'delivery_goal','delivery_status','delivery_completed_at','native_save_confirmed','checkpoint_only',
    'dry_run','manual_publish','draft_reopened','submit_count','submission_uncertain','no_resubmit','cleanup_warning',
    'publication_status','workflow_publication_status','receipt_state','receipt_pending','next_check_after_ms','observed_at',
    'evidenceDir','evidence_dir','publishedAt','published_at','public_url','publicUrl','publishURL','publishUrl','publish_url',
    'management_url','publish_url_kind','quality_warnings','content_type','native_cover_verified','native_tags_verified',
    'failure_code','failure_kind','retry_after','requires_user_action','accepted'];
  const safe = Object.fromEntries(allowed.filter(key=>result[key]!==undefined).map(key=>[key,result[key]]));
  if (typeof result.ai_statement_verified === 'boolean') safe.ai_statement_verified = result.ai_statement_verified;
  if (['pending','verified','mismatch'].includes(result.platform_fields_readback)) {
    safe.platform_fields_readback = result.platform_fields_readback;
  }
  if (result.native_rejection?.verified === true && result.native_rejection.accepted === false
    && result.native_rejection.submission_uncertain === false) {
    safe.native_rejection = Object.fromEntries(['verified','platform','reason','accepted','submission_uncertain','message','observed_at','retry_after']
      .filter(key=>result.native_rejection[key]!==undefined).map(key=>[key,result.native_rejection[key]]));
  }
  const bridgeFailure = safeBridgeFailure({bridgeAction: result.bridge_failure?.action,
    cdpMethod: result.bridge_failure?.method, bridgeFailureKind: result.bridge_failure?.kind,
    httpStatus: result.bridge_failure?.http_status});
  if (bridgeFailure) safe.bridge_failure = bridgeFailure;
  if(result.success===true&&result.status==='draft_ready'&&result.submit_count===0&&result.requires_native_visual_review===true
    &&['xiaohongshu','小红书'].includes(result.platform)&&path.isAbsolute(result.evidenceDir||'')
    &&typeof result.resume_proof_path==='string'&&path.dirname(result.resume_proof_path)===result.evidenceDir
    &&path.basename(result.resume_proof_path)==='xhs-long-retained-proof.json'
    &&Array.isArray(result.ordered_images)&&result.ordered_images.length>0&&result.ordered_images.length<=18
    &&result.ordered_images.every((image,index)=>image?.index===index+1&&image.loaded===true&&typeof image.path==='string'&&path.dirname(image.path)===result.evidenceDir
      &&/^[a-f0-9]{64}$/.test(image.sha256||'')&&['width','height','bytes'].every(key=>Number.isSafeInteger(image[key])&&image[key]>0))){
    safe.requires_native_visual_review=true;safe.resume_proof_path=result.resume_proof_path;
    safe.ordered_images=result.ordered_images.map(image=>Object.fromEntries(['index','path','sha256','width','height','bytes','loaded','role'].filter(key=>image[key]!==undefined).map(key=>[key,image[key]])));
  }
  const fields = ['public_readback_verified','publicReadbackVerified','management_verified','management_seen','managementSeen',
    'title_matched','titleMatched','body_matched','bodyMatched','identity_verified','account_matched','accountMatched',
    'anonymous_public_readback','anonymousPublicReadback','video_uploaded','description_matched'];
  safe.evidence = {};
  for (const key of fields) {
    if (typeof result[key] === 'boolean') safe[key] = result[key];
    if (typeof result.evidence?.[key] === 'boolean') safe.evidence[key] = result.evidence[key];
  }
  const anonymous = result.anonymous_public_readback ?? result.anonymousPublicReadback ?? safe.evidence.anonymous_public_readback ?? safe.evidence.anonymousPublicReadback;
  if (result.receipt_state && result.evidence) {
    const e = result.evidence;
    safe.receipt_evidence = {};
    for (const [key, limit] of [['source', 64], ['exact_title', 180], ['candidate_state', 120], ['candidate_created_at', 64], ['observed_at', 40]]) {
      if (typeof e[key] === 'string' || typeof e[key] === 'number') safe.receipt_evidence[key] = String(e[key]).slice(0, limit);
    }
    for (const key of ['identity_verified', 'title_match', 'known_id_match', 'request_ok', 'timed_out', 'interrupted']) {
      if (typeof e[key] === 'boolean') safe.receipt_evidence[key] = e[key];
    }
  }
  if (typeof anonymous==='boolean') safe.anonymous_public_readback=anonymous;
  if (result.evidence?.publicUrl) safe.evidence.publicUrl = publicArticleURL(result.evidence.publicUrl);
  if (result.native_cover_verification && typeof result.native_cover_verification === 'object') {
    const proof = result.native_cover_verification;
    safe.native_cover_verification = Object.fromEntries(['verified','observed_at','sha256','asset_id','platform_article_id','publish_account_id',
      'body_images_verified','native_url'].filter(key => proof[key] !== undefined).map(key => [key, proof[key]]));
    if (safe.native_cover_verification.native_url) {
      try {const url = new URL(safe.native_cover_verification.native_url);
        safe.native_cover_verification.native_url = url.protocol === 'https:' && !url.username && !url.password
          && ![...url.searchParams.keys()].some(key => /token|cookie|session|sign|auth|key/i.test(key)) ? url.href : '';
      } catch {safe.native_cover_verification.native_url = '';}
    }
  }
  if (result.native_tags_verification && typeof result.native_tags_verification === 'object') {
    const proof = result.native_tags_verification;
    const video = result.content_type === 'video';
    if (Array.isArray(proof.tags) && proof.tags.length > 0 && proof.tags.length <= (video ? 10 : 5)
      && proof.tags.every(tag => typeof tag === 'string' && tag === tag.trim() && [...tag].length > 0 && [...tag].length <= (video ? 30 : 20)
        && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(tag))) {
      safe.native_tags_verification = {verified: proof.verified === true, tags: [...proof.tags],
        ...(typeof proof.observed_at === 'string' ? {observed_at: proof.observed_at} : {})};
    } else safe.native_tags_verified = false;
  }
  if (result.body_image_evidence) {
    const proof = safeBodyImageEvidence(result.body_image_evidence);
    if (proof) safe.body_image_evidence = proof;
  }
  for (const key of ['public_url','publicUrl','publishURL','publishUrl','publish_url']) if (safe[key]) safe[key] = publicArticleURL(safe[key]);
  if (safe.management_url) {
    try {
      const url = new URL(safe.management_url);
      safe.management_url = url.protocol==='https:' && !url.username && !url.password && !url.hash
        && ![...url.searchParams.keys()].some(key=>/token|cookie|session|sign|xsec|auth|key/i.test(key)) ? url.href : '';
    } catch { safe.management_url = ''; }
  }
  return safe;
}

function safeBodyImageEvidence(proof) {
  if (proof?.contract_version === 'article-media-v1') return safeArticleMediaEvidence(proof);
  const cleanURL = value => {
    if (typeof value !== 'string' || value.length > 2048) return '';
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.port
        && ![...url.searchParams.keys()].some(key => /token|cookie|session|sign|auth|key/i.test(key)) ? url.href : '';
    } catch {return '';}
  };
  const expected = proof?.expected?.[0];
  const sourceURL = cleanURL(expected?.source_url);
  const genericLogo = proof?.contract_version === 'official-logo-v1';
  const expectedWidth = genericLogo ? proof.logo_width : 512, expectedHeight = genericLogo ? proof.logo_height : 512;
  const dimensionsValid = [expectedWidth, expectedHeight].every(value => Number.isSafeInteger(value) && value > 0 && value <= 4096);
  if (proof?.version !== 1 || proof.source !== 'csdn_native_preview'
    || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(proof.project_slug || '')
    || !Number.isSafeInteger(proof.source_article_id) || proof.source_article_id <= 0
    || !/^[a-f0-9]{64}$/.test(proof.body_sha256 || '')
    || !Number.isFinite(Date.parse(proof.observed_at)) || typeof proof.observed_at !== 'string'
    || !Array.isArray(proof.expected) || proof.expected.length !== 1 || expected?.role !== 'official_project_logo'
    || !sourceURL || !/^[a-f0-9]{64}$/.test(expected.sha256 || '')
    || !dimensionsValid || expected.width !== expectedWidth || expected.height !== expectedHeight || !Array.isArray(proof.images)) return null;
  let upload;
  if (proof.upload_mapping) {
    try {
      const raw = assertCsdnBodyUploadMapping({source_url: sourceURL, sha256: expected.sha256, ...(genericLogo ? {contract_version: 'official-logo-v1', logo_width: expectedWidth, logo_height: expectedHeight} : {})}, proof.upload_mapping);
      if (!/^[a-f0-9]{64}$/.test(proof.rendered_body_sha256 || '')) throw new Error('invalid rendered body hash');
      upload = {source: 'csdn_native_upload', verified: true, file_count: 1, source_url: sourceURL, source_sha256: expected.sha256,
        native_url: raw.native_url, observed_at: new Date(raw.observed_at).toISOString(), complete: true, natural_width: expectedWidth, natural_height: expectedHeight};
    } catch {return null;}
  }
  const images = proof.images.slice(0, 20).filter(image => image && typeof image === 'object').map(image => {
    const imageURL = value => upload && normalizeCsdnUploadedImageURL(value) || cleanURL(value);
    const src = imageURL(image.src), currentSrc = imageURL(image.current_src), actual = currentSrc || src;
    const originalURL = cleanURL(image.original_source_url);
    const attribute = ['data-original-src', 'original-src', 'data-origin-src'].includes(image.original_source_attribute)
      ? image.original_source_attribute : '';
    const transfer = originalURL === sourceURL && attribute && actual && /(^|\.)csdnimg\.cn$/i.test(new URL(actual).hostname)
      && !/avatar|placeholder|loading|default/i.test(new URL(actual).pathname);
    const inferredMatch = upload && actual === upload.native_url ? 'native_upload'
      : actual === sourceURL ? 'original_url' : transfer ? 'explicit_original_source' : 'none';
    const match = image.match === inferredMatch ? inferredMatch : 'none';
    const width = Number.isSafeInteger(image.natural_width) && image.natural_width > 0 ? image.natural_width : 0;
    const height = Number.isSafeInteger(image.natural_height) && image.natural_height > 0 ? image.natural_height : 0;
    return {src, current_src: currentSrc, original_source_url: attribute ? originalURL : '',
      original_source_attribute: attribute, match, complete: image.complete === true,
      natural_width: width, natural_height: height,
      verified: image.verified === true && (upload ? match === 'native_upload' : match !== 'none')
        && image.complete === true && width === expectedWidth && height === expectedHeight};
  });
  const verified = proof.verified === true && proof.preview_found === true && images.some(image => image.verified) && (!upload || images.length === 1);
  const reasons = ['preview_missing', 'image_missing', 'image_not_loaded', 'image_dimensions_mismatch', 'image_count_mismatch', 'image_source_mismatch', 'verified'];
  return {version: 1, source: 'csdn_native_preview', observed_at: new Date(proof.observed_at).toISOString(),
    verified, reason: verified ? 'verified' : reasons.includes(proof.reason) && proof.reason !== 'verified' ? proof.reason : 'image_source_mismatch',
    preview_found: proof.preview_found === true, project_slug: proof.project_slug, source_article_id: proof.source_article_id,
    body_sha256: proof.body_sha256,
    ...(genericLogo ? {contract_version: 'official-logo-v1', logo_width: expectedWidth, logo_height: expectedHeight} : {}), expected: [{role: 'official_project_logo', source_url: sourceURL,
      sha256: expected.sha256, width: expectedWidth, height: expectedHeight}], images,
    ...(upload ? {upload_mapping: upload, rendered_body_sha256: proof.rendered_body_sha256} : {})};
}

// This receipt contains local-source hashes and native DOM load evidence. It
// never claims that CSDN bytes were independently downloaded and hashed.
function safeArticleMediaEvidence(proof) {
  const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const validDate = value => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
  const dimension = value => Number.isSafeInteger(value) && value > 0 && value <= 4096;
  if (proof?.version !== 1 || proof.source !== 'csdn_native_preview' || !validDate(proof.observed_at)
    || !Number.isSafeInteger(proof.source_article_id) || proof.source_article_id <= 0
    || ![proof.body_sha256, proof.manifest_sha256, proof.rendered_body_sha256].every(validHash)
    || !Array.isArray(proof.expected) || proof.expected.length !== 2
    || !Array.isArray(proof.upload_mappings) || proof.upload_mappings.length !== 2
    || !Array.isArray(proof.images) || proof.images.length !== 2) return null;
  const expected = [], mappings = [];
  for (let index = 0; index < 2; index++) {
    const image = proof.expected[index], raw = proof.upload_mappings[index];
    const role = index === 0 ? 'cover' : 'body_card', insertAt = index === 0 ? 'start' : 'end';
    if (!image || image.role !== role || image.insert_at !== insertAt || !validHash(image.sha256)
      || !dimension(image.width) || !dimension(image.height) || !validDate(raw?.observed_at)
      || Date.parse(raw.observed_at) > Date.parse(proof.observed_at)) return null;
    try {
      assertCsdnBodyUploadMapping({contract_version: 'article-media-v1', role, sha256: image.sha256,
        width: image.width, height: image.height, source_article_id: proof.source_article_id,
        body_sha256: proof.body_sha256, manifest_sha256: proof.manifest_sha256}, raw);
    } catch {return null;}
    expected.push({role, sha256: image.sha256, width: image.width, height: image.height, insert_at: insertAt});
    mappings.push({source: 'csdn_native_upload', verified: true, file_count: 1, role, source_article_id: proof.source_article_id,
      body_sha256: proof.body_sha256, manifest_sha256: proof.manifest_sha256, source_sha256: image.sha256,
      native_url: raw.native_url, observed_at: new Date(raw.observed_at).toISOString(), complete: true,
      natural_width: image.width, natural_height: image.height});
  }
  if (expected[0].sha256 === expected[1].sha256 || mappings[0].native_url === mappings[1].native_url) return null;
  const images = [];
  for (let index = 0; index < 2; index++) {
    const raw = proof.images[index], wanted = expected[index], upload = mappings[index];
    if (!raw || typeof raw !== 'object' || raw.role !== wanted.role) return null;
    const src = normalizeCsdnUploadedImageURL(raw.src), currentSrc = normalizeCsdnUploadedImageURL(raw.current_src);
    // A rejected selected source cannot fall back to a legitimate src field.
    const actual = raw.current_src ? currentSrc : src;
    const match = raw.match === 'native_upload' && actual === upload.native_url ? 'native_upload' : 'none';
    const width = dimension(raw.natural_width) ? raw.natural_width : 0;
    const height = dimension(raw.natural_height) ? raw.natural_height : 0;
    images.push({role: wanted.role, src, current_src: currentSrc, match, complete: raw.complete === true,
      natural_width: width, natural_height: height,
      verified: raw.verified === true && match === 'native_upload' && raw.complete === true && width === wanted.width && height === wanted.height});
  }
  const verified = proof.verified === true && proof.preview_found === true && images.every(image => image.verified);
  const reasons = ['preview_missing', 'image_count_mismatch', 'rendered_hash_mismatch', 'body_mismatch', 'upload_mapping_mismatch',
    'image_source_mismatch', 'image_not_loaded', 'image_dimensions_mismatch'];
  return {version: 1, source: 'csdn_native_preview', observed_at: new Date(proof.observed_at).toISOString(), verified,
    reason: verified ? 'verified' : reasons.includes(proof.reason) ? proof.reason : 'image_source_mismatch',
    preview_found: proof.preview_found === true, contract_version: 'article-media-v1', source_article_id: proof.source_article_id,
    body_sha256: proof.body_sha256, manifest_sha256: proof.manifest_sha256, rendered_body_sha256: proof.rendered_body_sha256,
    expected, upload_mappings: mappings, images};
}
