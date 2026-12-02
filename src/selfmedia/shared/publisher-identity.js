'use strict';

const { assertWeiboEditorIdentity } = require('../weibo-publisher');
const { assertCnblogsEditorIdentity } = require('../cnblogs-publisher');
const { readXhsPublisherIdentity } = require('../xiaohongshu/xhs-publisher-identity');
const { extractProfileFromPage, normalizeProfile, hasReliableAccountIdentity } = require('../../platform-account-sync');
const { sleep } = require('./publish-utils');

async function assertPublisherIdentity(page, platform, payload, {pause = sleep} = {}) {
  const expectedID = String(payload.platform_user_id || '').trim();
  const expectedKey = String(payload.username || payload.platform_user_key || payload.account_name || '').trim();
  if (!expectedID && !expectedKey) throw new Error('发布账号缺少可核验身份，请先同步账号');
  if (platform === 'weibo') return assertWeiboEditorIdentity(page,{userId:expectedID,nickname:String(payload.nickname || payload.account_name || '').trim()});
  if (platform === 'cnblogs') return assertCnblogsEditorIdentity(page,{userKey:expectedKey || expectedID,nickname:String(payload.nickname || payload.account_name || '').trim()});
  if (platform === 'zhihu') {
    const inspect=async()=>{const response=await fetch('/api/v4/me',{credentials:'include'}),me=await response.json();return{url:location.href,status:response.status,uid:me.url_token,name:me.name};};
    const owner=typeof page.bridgeCommand==='function'?await page.bridgeCommand('evaluate',{world:'MAIN',code:'('+inspect.toString()+')()'}):await page.evaluateFunction(inspect);
    const nickname = String(payload.nickname || payload.account_name || '').trim();
    if(!owner?.url)throw Object.assign(new Error('知乎当前登录身份响应未完整读取，未写入或提交'),{code:'zhihu_identity_read_incomplete'});
    const url=new URL(owner.url);
    if(owner.status!==200||url.origin!=='https://www.zhihu.com'||url.pathname!=='/people/'+expectedID||owner.uid!==expectedID||(nickname&&owner.name!==nickname))throw new Error('知乎当前登录身份响应与原绑定不匹配，已停止写入和提交');
    return{platform:'zhihu',platform_user_id:owner.uid,platform_user_key:owner.uid,username:owner.uid,nickname:owner.name,account_name:owner.name,login_detected:true,identity_source:'native_current_user_response'};
  }
  let profile = platform==='xiaohongshu'&&typeof page.bridgeCommand==='function'
    ? await readXhsPublisherIdentity(page,extractProfileFromPage)
    : await page.evaluateFunction(extractProfileFromPage, platform);
  if (platform === 'douyin') profile = normalizeProfile(profile, platform);
  const hasIdentity = () => hasReliableAccountIdentity(profile, platform)
    && (platform !== 'douyin' || !expectedID || Boolean(profile.platform_user_id));
  // The publishing shell may appear before its account/profile link loads.
  // Retry only missing identity, never a reliable but different account.
  for (let attempt = 1; ['toutiao','douyin'].includes(platform) && !hasIdentity() && attempt < (platform === 'douyin' ? 6 : 3); attempt++) {
    if (page.abortSignal?.aborted) throw new Error('发布任务已停止，未继续读取身份');
    await pause(800);
    profile = await page.evaluateFunction(extractProfileFromPage, platform);
    if (platform === 'douyin') profile = normalizeProfile(profile, platform);
  }
  if(platform==='xiaohongshu'&&profile?.identity_source!=='creator_api')throw new Error('小红书未取得当前登录身份响应，已停止写入和提交');
  if (!hasIdentity()) throw new Error('未核实当前登录身份，已停止写入和提交');
  const actualID = String(profile.platform_user_id || '').trim();
  const actualKeys = [profile.username,profile.platform_user_key,profile.account_name,profile.nickname].map(x=>String(x || '').trim().toLowerCase()).filter(Boolean);
  if (expectedID ? expectedID!==actualID : !actualKeys.includes(expectedKey.toLowerCase())) throw new Error('当前浏览器登录账号与任务绑定不匹配，已停止写入和提交');
  return profile;
}

module.exports = {assertPublisherIdentity};
