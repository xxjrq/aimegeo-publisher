const assert = require("node:assert/strict");
const test = require("node:test");
const easyWebBridge = require("../src/easy-webbridge-client");
const {uploadFilesThroughEasyWebBridge,selectTaskTabForNativeUpload} = require("../src/cdp-client");

function ownedUploadPage({state={uploadDialogVisible:true,exactZeroCount:true,cropVisible:false,progressVisible:false,editorImageCount:0}}={}) {
  const calls=[];
  return {calls,control:{ownedTabIds:new Set([7])},tabId:7,
    bridgeCommand:async (...args)=>{calls.push(["bridge",...args]);throw new Error("File selection changed: expected 1 files, selected 0");},
    evaluateFunction:async()=>({...state}),
    send:async(method,params)=>{calls.push(["cdp",method,params]);
      if(method==="DOM.getDocument")return {root:{nodeId:1}};
      if(method==="DOM.querySelector")return {nodeId:2};
      return {};}
  };
}

test("Easy WebBridge upload retries zero-file selection only in the owned, settled, empty image dialog", async () => {
  const calls = [];
  const page = ownedUploadPage();
  page.calls.push(...calls);
  await uploadFilesThroughEasyWebBridge(page, ["/private/logo.png"], "input[type=file][data-upload-token=one]");
  assert.equal(page.calls[0][0], "bridge");
  assert.ok(page.calls.some(call => call[0] === "cdp" && call[1] === "DOM.setFileInputFiles"));
});

test("Easy WebBridge upload does not retry unrelated errors", async () => {
  let cdpCalls = 0;
  const page = {
    bridgeCommand: async () => { throw new Error("browser disconnected"); },
    send: async () => { cdpCalls++; return {}; }
  };
  await assert.rejects(uploadFilesThroughEasyWebBridge(page, ["/private/logo.png"], "input[type=file]"), /browser disconnected/);
  assert.equal(cdpCalls, 0);
});

test("Easy WebBridge upload does not retry when the tab is not owned by this task", async () => {
  const page=ownedUploadPage();
  page.control.ownedTabIds.clear();
  await assert.rejects(uploadFilesThroughEasyWebBridge(page,["/private/logo.png"],"input[type=file]"),/selected 0/);
  assert.equal(page.calls.some(call=>call[0]==="cdp"),false);
});

for (const [name,state] of [
  ["upload started",{uploadDialogVisible:true,exactZeroCount:false,cropVisible:false,progressVisible:true,editorImageCount:0}],
  ["crop opened",{uploadDialogVisible:true,exactZeroCount:true,cropVisible:true,progressVisible:false,editorImageCount:0}],
  ["editor image inserted",{uploadDialogVisible:true,exactZeroCount:false,cropVisible:false,progressVisible:false,editorImageCount:1}],
  ["upload dialog missing",{uploadDialogVisible:false,exactZeroCount:false,cropVisible:false,progressVisible:false,editorImageCount:0}]
]) {
  test(`Easy WebBridge upload does not retry when ${name}`,async()=>{
    const page=ownedUploadPage({state});
    await assert.rejects(uploadFilesThroughEasyWebBridge(page,["/private/logo.png"],"input[type=file]"),/selected 0/);
    assert.equal(page.calls.some(call=>call[0]==="cdp"),false);
  });
}

test("explicit user foreground request selects only the owned task tab",async()=>{
  const page={controlUri:"easy-webbridge://control/task",tabId:7,
    control:{browserId:"exact-browser",base:"http://127.0.0.1",session:"task",ownedTabIds:new Set([7]),ownedGroupIds:new Set([9])}};
  let tabs=[{id:3,windowId:1,groupId:-1,active:true},{id:7,windowId:1,groupId:9,active:false}];
  const calls=[];const original=easyWebBridge.command;
  easyWebBridge.command=async(id,action,args)=>{
    calls.push({id,action,args});
    if(action==="list_tabs")return tabs.map(x=>({...x}));
    if(action==="activate_tab"){
      tabs=tabs.map(x=>({...x,active:x.windowId===1&&x.id===args.tabId}));
      return {tabId:args.tabId};
    }
    throw new Error(`unexpected ${action}`);
  };
  try {
    const selected=await selectTaskTabForNativeUpload(page,{focus:false,userRequestedForeground:true});
    assert.equal(selected.selected,true);
    assert.equal(selected.prior_active_tab_id,3);
    assert.deepEqual(calls.find(x=>x.action==="activate_tab").args,{tabId:7,focus:false,session:"task"});
    const restore=await selected.restore();
    assert.equal(restore.restored,true);
    assert.equal(tabs.find(x=>x.id===3).active,true);
    assert.equal(calls.filter(x=>x.action==="activate_tab").length,2);
    assert.equal(calls.at(-2).args.focus,false);
  } finally {easyWebBridge.command=original;}
});

test("normal native upload never selects or restores a tab even with focus false",async()=>{
  const page={controlUri:"easy-webbridge://control/task",tabId:7,
    control:{browserId:"exact-browser",base:"http://127.0.0.1",ownedTabIds:new Set([7]),ownedGroupIds:new Set([9])}};
  const original=easyWebBridge.command;
  easyWebBridge.command=async()=>{throw new Error("background upload must not select a tab");};
  try {
    const selected=await selectTaskTabForNativeUpload(page,{focus:false});
    assert.equal(selected.selected,false);
    assert.equal(selected.reason,"background_publication_required");
    assert.equal((await selected.restore()).restored,false);
  } finally {easyWebBridge.command=original;}
});

test("native upload cannot activate a tab that this task does not own",async()=>{
  const page={controlUri:"easy-webbridge://control/task",tabId:7,
    control:{browserId:"exact-browser",base:"http://127.0.0.1",ownedTabIds:new Set(),ownedGroupIds:new Set()}};
  await assert.rejects(selectTaskTabForNativeUpload(page,{focus:false}),/本任务创建/);
});
