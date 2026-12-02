const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const sharp=require('../../../app/frontend/node_modules/sharp');
const {__test:{verifiedXhsNativeImagePaths}}=require('../src/publish-service');
test('publishes the verified PNG conversion without changing the original JPEG source reference',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'aigeo-xhs-png-'));
  try{const bytes=await sharp({create:{width:32,height:18,channels:3,background:'blue'}}).png().toBuffer(),file=path.join(dir,'converted.png');await fs.writeFile(file,bytes);
    const originals=['saved-source.jpg'],assets=[{path:file,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),width:32,height:18}];
    assert.deepEqual(verifiedXhsNativeImagePaths(originals,assets),[file]);assert.deepEqual(originals,['saved-source.jpg']);
    assert.throws(()=>verifiedXhsNativeImagePaths(originals,[{...assets[0],sha256:'0'.repeat(64)}]),/文件已变化/);
    assert.throws(()=>verifiedXhsNativeImagePaths(originals,[{...assets[0],width:33}]),/文件已变化/);
    assert.equal(verifiedXhsNativeImagePaths(originals),originals);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
