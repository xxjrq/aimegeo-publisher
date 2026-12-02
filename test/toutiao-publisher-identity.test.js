const test = require('node:test');
const assert = require('node:assert/strict');
const {__test:{assertPublisherIdentity}} = require('../src/publish-service');
const owned = {login_detected:true,platform_user_id:'owned',account_name:'原账号'};
test('Toutiao waits for a missing profile before verifying its exact account',async()=>{
  let reads=0,waits=0;
  const page={evaluateFunction:async()=>++reads===1?{login_detected:false}:owned};
  assert.equal(await assertPublisherIdentity(page,'toutiao',{platform_user_id:'owned'},{pause:async()=>{waits++;}}),owned);
  assert.equal(reads,2);assert.equal(waits,1);
});
test('Toutiao never waits past a reliable foreign account',async()=>{
  let reads=0;
  const page={evaluateFunction:async()=>{reads++;return {...owned,platform_user_id:'foreign'};}};
  await assert.rejects(assertPublisherIdentity(page,'toutiao',{platform_user_id:'owned'},{pause:async()=>{throw Error('must not wait');}}),/账号与任务绑定不匹配/);
  assert.equal(reads,1);
});
test('Toutiao stops after bounded reads when identity remains absent',async()=>{
  let reads=0,waits=0;
  const page={evaluateFunction:async()=>{reads++;return {login_detected:false};}};
  await assert.rejects(assertPublisherIdentity(page,'toutiao',{platform_user_id:'owned'},{pause:async()=>{waits++;}}),/未核实当前登录身份/);
  assert.equal(reads,3);assert.equal(waits,2);
});
