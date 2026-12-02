const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {resolveLocalImageURL}=require('../src/local-image-source');
test('client-owned image URLs resolve locally without HTTP credentials or requests',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aigeo-local-image-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const root=path.join(dir,'images');fs.mkdirSync(root);const file=path.join(root,'封面.png');fs.writeFileSync(file,'test-only');
 assert.equal(resolveLocalImageURL('http://127.0.0.1:43101/assets/images/%E5%B0%81%E9%9D%A2.png',root),fs.realpathSync(file));
 assert.equal(resolveLocalImageURL('https://public.example/assets/images/image.png',root),'');
 assert.throws(()=>resolveLocalImageURL('http://localhost:43101/assets/images/missing.png',root),/不存在/);
 assert.throws(()=>resolveLocalImageURL('http://localhost:43101/assets/images/cover.png',''),/目录未配置/);
 const secret=path.join(dir,'outside.png');fs.writeFileSync(secret,'outside');fs.symlinkSync(secret,path.join(root,'linked.png'));
 assert.throws(()=>resolveLocalImageURL('http://127.0.0.1:43101/assets/images/linked.png',root),/越界/);
 assert.throws(()=>resolveLocalImageURL('http://127.0.0.1:43101/assets/images/%2e%2e%2foutside.png',root),/越界/);
});
