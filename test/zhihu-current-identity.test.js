const test=require('node:test');
const assert=require('node:assert/strict');
const {__test:{assertPublisherIdentity}}=require('../src/publish-service');
test('Zhihu current-user response verifies the exact original account without waiting for profile buttons or avatar alt text',async()=>{
 const original={url:'https://www.zhihu.com/people/owned',status:200,uid:'owned',name:'原账号'},payload={platform_user_id:'owned',nickname:'原账号'};
 let value=original,calls=0;const page={bridgeCommand:async(action,args)=>{assert.equal(action,'evaluate');assert.equal(args.world,'MAIN');assert.match(args.code,/api\/v4\/me/);calls++;return value},evaluateFunction:async()=>{throw Error('stale CDP path must not be used')}};
 assert.equal((await assertPublisherIdentity(page,'zhihu',payload)).identity_source,'native_current_user_response');assert.equal(calls,1);
 for(const change of [{status:401},{uid:'foreign'},{name:'其他账号'},{url:'https://www.zhihu.com/people/foreign'},{url:'https://evil.invalid/people/owned'}]){value={...original,...change};await assert.rejects(assertPublisherIdentity(page,'zhihu',payload),/原绑定不匹配/)}
});
