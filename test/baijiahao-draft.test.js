const test = require('node:test');
const assert = require('node:assert/strict');
const {__test:{saveBaijiahaoDraft,markdownToParagraphs,assertPublisherIdentity}} = require('../src/publish-service');
test('Markdown conversion preserves repository URLs, flags and code identifiers',()=>{
  const url='https://github.com/name/easy-xianyu_title-copy-free';
  const blocks=markdownToParagraphs('# 项目说明\n- '+url+'\n> 使用 --dry-run 和 foo_bar');
  assert.deepEqual(blocks,['项目说明',url,'使用 --dry-run 和 foo_bar']);
});
test('bound identity requires the real current platform account',async()=>{
  const profile={login_detected:true,platform_user_id:'123',username:'operator'};
  const p={evaluateFunction:async()=>profile};
  assert.equal((await assertPublisherIdentity(p,'csdn',{platform_user_id:'123'})).username,'operator');
  await assert.rejects(assertPublisherIdentity(p,'csdn',{platform_user_id:'456'}),/不匹配/);
  await assert.rejects(assertPublisherIdentity({evaluateFunction:async()=>({...profile,login_detected:false})},'csdn',{platform_user_id:'123'}),/未核实/);
  await assert.rejects(assertPublisherIdentity(p,'csdn',{}),/缺少/);
});

function page(states) {
  const calls = [];
  return {calls, evaluateFunction:async fn=>{
    if (fn.toString().includes('存草稿')) {calls.push('save');return {ok:true};}
    return states.shift();
  },send:async(method,args)=>{calls.push({method,args});}};
}
const state={url:'https://baijiahao.baidu.com/builder/rc/edit?article_id=123&type=news',title:'真实文章',body:'完整正文\n第二段'};
test('Baijiahao only saves and reopens the same draft without final submission',async()=>{
  const p=page([state,state,state]);
  const result=await saveBaijiahaoDraft(p,state.title,state.body,{ok:true});
  assert.equal(result.status,'draft_saved');assert.equal(result.platform_article_id,'123');
  assert.equal(result.submit_count,0);assert.equal(result.manual_publish,true);
  assert.deepEqual(p.calls,['save',{method:'Page.navigate',args:{url:state.url}}]);
  assert.equal(result.quality_warnings.length,1);
});
test('partial body never passes draft readback and is not saved again',async()=>{
  const p=page([state,state,{...state,body:'完整正文'}]);
  const result=await saveBaijiahaoDraft(p,state.title,state.body);
  assert.equal(result.status,'needs_user_action');assert.equal(result.submit_count,0);
  assert.equal(p.calls.filter(x=>x==='save').length,1);
});
test('wrong input and foreign draft URL stop without publishing',async()=>{
  const wrong=page([{...state,title:'其他稿件'}]);
  assert.equal((await saveBaijiahaoDraft(wrong,state.title,state.body)).status,'needs_user_action');
  assert.equal(wrong.calls.length,0);
  const foreign=page([state,{...state,url:'https://attacker.test/builder/rc/edit?article_id=123'}]);
  assert.equal((await saveBaijiahaoDraft(foreign,state.title,state.body)).status,'needs_user_action');
  assert.deepEqual(foreign.calls,['save']);
});
