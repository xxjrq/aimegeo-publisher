const test=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('../../../app/frontend/node_modules/jsdom/lib/api.js');
const {__test:{restoreCsdnImportedTitle}}=require('../src/publish-service');
function pageWith(title){
  const dom=new JSDOM('<input class="article-bar__title--input"><button class="article-bar__title-display"></button>',{runScripts:'outside-only'});
  dom.window.document.querySelector('input').value=title;
  return {dom,page:{evaluateFunction:async(fn,arg)=>dom.window.eval('('+fn.toString()+')('+JSON.stringify(arg)+')')}};
}
test('restores the exact original title after CSDN replaces it with our imported filename',async()=>{
  const {dom,page}=pageWith('aigeo-csdn-1794920258839-9b4fe8c35f156');let events=0;
  dom.window.document.querySelector('input').addEventListener('input',()=>events++);
  try{const result=await restoreCsdnImportedTitle(page,'用户的原标题');assert.equal(result.changed,true);assert.equal(result.title,'用户的原标题');assert.equal(events,1);}finally{dom.window.close();}
});
test('does not overwrite an arbitrary different title or the already correct title',async()=>{
  for(const title of ['用户的原标题','另一篇文章','aigeo-csdn-foreign']){
    const {dom,page}=pageWith(title);try{const result=await restoreCsdnImportedTitle(page,'用户的原标题');assert.equal(result.changed,false);assert.equal(dom.window.document.querySelector('input').value,title);}finally{dom.window.close();}
  }
});
