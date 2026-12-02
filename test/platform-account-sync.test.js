const test = require("node:test");
const assert = require("node:assert/strict");

const {
  extractProfileFromPage,
  hasReliableAccountIdentity,
  isDouyinProfilePage,
  isCsdnProfilePage,
  findCsdnProfilePage,
  getCsdnProfileNavigationURL,
  normalizePlatform
} = require("../src/platform-account-sync");

test('XHS identity reuses the existing bounded fetch and distinguishes live API identity from saved-state fallback',async()=>{
  const vm=require('node:vm'),budgets=[];
  const context={document:{body:{innerText:'天丁'},title:'小红书创作服务平台',images:[],querySelector:()=>null,querySelectorAll:()=>[]},
    location:{href:'https://creator.xiaohongshu.com/publish/publish',hostname:'creator.xiaohongshu.com',pathname:'/publish/publish'},
    localStorage:{getItem:()=>JSON.stringify({userId:'old-user',redId:'old-red',userName:'旧账号'})},AbortController,
    setTimeout:(fn,ms)=>{budgets.push(ms);return setImmediate(fn);},clearTimeout:clearImmediate,
    fetch:async()=>({ok:true,json:async()=>({success:true,data:{userId:'current-user',redId:'current-red',userName:'当前账号'}})})};
  const extract=vm.runInNewContext(`(${extractProfileFromPage.toString()})`,context);
  const live=await extract('xiaohongshu');assert.equal(live.platform_user_id,'current-user');assert.equal(live.identity_source,'creator_api');
  context.fetch=(_url,options)=>new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('aborted'))));
  const stalled=await extract('xiaohongshu');assert.equal(stalled.platform_user_id,'old-user');assert.equal(stalled.identity_source,'creator_saved_state');
  context.fetch=async()=>({ok:false,json:async()=>({success:false})});const rejected=await extract('xiaohongshu');assert.equal(rejected.identity_source,'creator_saved_state');
  assert.ok(budgets.length===3&&budgets.every(ms=>ms===5000));
});

test("Douyin account sync uses the profile page, not the creator center host", () => {
  assert.equal(isDouyinProfilePage("https://www.douyin.com/user/self"), true);
  assert.equal(isDouyinProfilePage("https://www.douyin.com/user/abc123/"), true);
  assert.equal(isDouyinProfilePage("https://creator.douyin.com/creator-micro/content/manage"), false);
  assert.equal(isDouyinProfilePage("https://www.douyin.com/search/hit"), false);
});

test("CSDN identity extraction works after serialization into the Easy WebBridge page", async () => {
  const previous = {
    document: global.document,
    location: global.location,
    fetch: global.fetch,
    localStorage: global.localStorage,
    sessionStorage: global.sessionStorage
  };
  global.document = {
    body: { innerText: "" },
    title: "EasyBr指纹浏览器-CSDN博客",
    cookie: "",
    images: [],
    querySelector: () => null
  };
  global.location = { hostname: "blog.csdn.net", href: "https://blog.csdn.net/weixin_56024418", pathname: "/weixin_56024418" };
  global.fetch = async () => ({
    json: async () => ({
      data: {
        userId: "weixin_56024418",
        userName: "weixin_56024418",
        nickname: "EasyBr指纹浏览器",
        avatar: "https://profile-avatar.csdnimg.cn/avatar.jpg"
      }
    })
  });
  try {
    const isolatedExtractor = Function(`return (${extractProfileFromPage.toString()})`)();
    const profile = await isolatedExtractor("csdn");
    assert.equal(profile.platform_user_id, "weixin_56024418");
    assert.equal(profile.username, "weixin_56024418");
    assert.equal(profile.nickname, "EasyBr指纹浏览器");
    global.fetch = async () => ({ json: async () => ({ data: {
      userId: "weixin_56024418", username: "weixin_56024418", nickname: "weixin_56024418"
    } }) });
    const slugOnlyProfile = await isolatedExtractor("csdn");
    assert.equal(slugOnlyProfile.username, "weixin_56024418");
    assert.equal(slugOnlyProfile.nickname, "EasyBr指纹浏览器");
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete global[key];
      else global[key] = value;
    }
  }
});

test("CSDN sync selects the account profile and never mistakes the creator center for it", () => {
  const creator = { id: 1, url: "https://mp.csdn.net/mp_blog/manage/article" };
  const otherProfile = { id: 2, url: "https://blog.csdn.net/another_user" };
  const accountProfile = { id: 3, url: "https://blog.csdn.net/weixin_56024418" };
  const pages = [creator, otherProfile, accountProfile];

  assert.equal(isCsdnProfilePage(creator.url), false);
  assert.equal(isCsdnProfilePage("https://blog.csdn.net/weixin_56024418/article/details/123"), false);
  assert.equal(findCsdnProfilePage(pages, "weixin_56024418"), accountProfile);
  assert.equal(findCsdnProfilePage([creator, otherProfile], "weixin_56024418"), null);
  assert.equal(getCsdnProfileNavigationURL("about:blank", "weixin_56024418"), "https://blog.csdn.net/weixin_56024418");
  assert.equal(getCsdnProfileNavigationURL(creator.url, "weixin_56024418"), "https://blog.csdn.net/weixin_56024418");
  assert.equal(getCsdnProfileNavigationURL(accountProfile.url, "weixin_56024418"), "");
});

test("CSDN personal profile title supplies the display name when its user-info API is unavailable", async () => {
  const previous = {
    document: global.document,
    location: global.location,
    fetch: global.fetch,
    localStorage: global.localStorage,
    sessionStorage: global.sessionStorage
  };
  global.document = {
    body: { innerText: "" },
    title: "EasyBr指纹浏览器-CSDN博客",
    cookie: "UserName=weixin_56024418",
    images: [
      { currentSrc: "https://profile-avatar.csdnimg.cn/default.jpg!3", getAttribute: () => "" },
      { currentSrc: "https://i-avatar.csdnimg.cn/avatar_weixin_56024418.jpg!2", getAttribute: () => "" }
    ],
    querySelector: () => null
  };
  global.location = {
    hostname: "blog.csdn.net",
    href: "https://blog.csdn.net/weixin_56024418",
    pathname: "/weixin_56024418"
  };
  global.fetch = async () => { throw new Error("Failed to fetch"); };
  global.localStorage = { length: 0, getItem: () => null };
  global.sessionStorage = { length: 0, getItem: () => null };

  try {
    const isolatedExtractor = Function(`return (${extractProfileFromPage.toString()})`)();
    const profile = await isolatedExtractor("csdn");
    assert.equal(profile.platform_user_id, "weixin_56024418");
    assert.equal(profile.username, "weixin_56024418");
    assert.equal(profile.nickname, "EasyBr指纹浏览器");
    assert.equal(profile.avatar_url, "https://i-avatar.csdnimg.cn/avatar_weixin_56024418.jpg!2");
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete global[key];
      else global[key] = value;
    }
  }
});

test('CSDN identity ignores editor layoutSettings and generic record IDs while preserving explicitly bound user IDs', async () => {
  const {extractCsdnIdentity}=require('../src/platform-account-sync');
  assert.equal(Boolean(extractCsdnIdentity({id:'layoutSettings',type:'layoutSettings',data:{},hash:'revision'}).platform_user_id),false);
  assert.equal(extractCsdnIdentity({data:[{id:'layoutSettings',name:'editor preference'},{userName:'weixin_56024418',userId:'verified-account-id',nickname:'EasyBr指纹浏览器'}]}).platform_user_id,'verified-account-id');
  assert.equal(extractCsdnIdentity({id:'numeric-account-id',userName:'weixin_56024418'}).platform_user_id,'numeric-account-id');
  const vm=require('node:vm');
  const document={body:{innerText:''},title:'写文章-CSDN博客',cookie:'UserName=weixin_56024418',images:[],querySelector:()=>null};
  const context={document,location:{hostname:'editor.csdn.net',pathname:'/md/',href:'https://editor.csdn.net/md/'},
    fetch:async()=>{throw new Error('native account API unavailable')},
    localStorage:{'data/layoutSettings':JSON.stringify({id:'layoutSettings',type:'layoutSettings',data:{},hash:'revision'}),getItem(key){return this[key]||null;}},
    sessionStorage:{getItem(){return null;}}};
  const profile=await vm.runInNewContext(`(${extractProfileFromPage.toString()})('csdn')`,context);
  assert.equal(profile.platform_user_id,'weixin_56024418');assert.equal(profile.username,'weixin_56024418');
});

test("Toutiao publishing page derives numeric identity from its same-origin profile link, not the greeting", async () => {
  const vm = require("node:vm");
  const link = {
    getAttribute(name) {
      return name === "href" ? "/c/user/99587920732/" : name === "title" ? "找源码网的个人主页" : "";
    },
    get textContent() { return "找源码网"; }
  };
  const document = {
    body: { innerText: "中午好，找源码网查看成长权益信用分100分头条认证未认证设置退出登录" },
    title: "头条号创作",
    cookie: "",
    images: [],
    querySelectorAll(selector) { return selector === "a[href*='/c/user/']" ? [link] : []; },
    querySelector(selector) {
      if (selector === ".name" || selector.includes("[class*='name']")) return { textContent: this.body.innerText };
      return null;
    }
  };
  const context = {
    document,
    location: { href: "https://mp.toutiao.com/profile_v4/graphic/publish", origin: "https://mp.toutiao.com", hostname: "mp.toutiao.com", pathname: "/profile_v4/graphic/publish" },
    fetch: async () => { throw new Error("profile endpoint unavailable"); },
    localStorage: { length: 0, getItem: () => null },
    sessionStorage: { length: 0, getItem: () => null },
    URL
  };
  const isolatedExtractor = vm.runInNewContext(`(${extractProfileFromPage.toString()})`, context);
  const profile = await isolatedExtractor("toutiao");
  assert.equal(profile.platform_user_id, "99587920732");
  assert.equal(profile.username, "找源码网");
  assert.equal(profile.nickname, "找源码网");
  assert.equal(profile.login_detected, true);
  assert.equal(hasReliableAccountIdentity(profile, "toutiao"), true);
});

test("Toutiao ignores untrusted cross-origin profile links and never promotes a display name to numeric ID", async () => {
  const vm = require("node:vm");
  const link = { getAttribute: (name) => name === "href" ? "https://attacker.example/c/user/99587920732/" : "找源码网的个人主页", textContent: "找源码网" };
  const document = {
    body: { innerText: "找源码网" }, title: "头条号创作", cookie: "", images: [],
    querySelectorAll: () => [link], querySelector: () => null
  };
  const context = {
    document,
    location: { href: "https://mp.toutiao.com/profile_v4/graphic/publish", origin: "https://mp.toutiao.com", hostname: "mp.toutiao.com", pathname: "/profile_v4/graphic/publish" },
    fetch: async () => { throw new Error("profile endpoint unavailable"); },
    localStorage: { length: 0, getItem: () => null },
    sessionStorage: { length: 0, getItem: () => null }, URL
  };
  const isolatedExtractor = vm.runInNewContext(`(${extractProfileFromPage.toString()})`, context);
  const profile = await isolatedExtractor("toutiao");
  assert.equal(profile.platform_user_id, "");
  assert.notEqual(profile.platform_user_id, "找源码网");
  assert.equal(profile.login_detected, false);
});

test("Toutiao publishing page accepts its verified public www.toutiao.com profile link", async () => {
  const vm = require("node:vm");
  const link = {
    getAttribute: (name) => name === "href" ? "//www.toutiao.com/c/user/99587920732/?enter_from=mp_profile" : name === "title" ? "找源码网的个人主页" : null,
    textContent: "找源码网"
  };
  const document = {body:{innerText:"中午好，找源码网"},title:"头条号",cookie:"",images:[],querySelectorAll:()=>[link],querySelector:()=>null};
  const context = {
    document,
    location:{href:"https://mp.toutiao.com/profile_v4/graphic/publish",origin:"https://mp.toutiao.com",hostname:"mp.toutiao.com",pathname:"/profile_v4/graphic/publish"},
    fetch:async()=>{throw new Error("profile endpoint unavailable")},
    localStorage:{length:0,getItem:()=>null},sessionStorage:{length:0,getItem:()=>null},URL
  };
  const isolatedExtractor=vm.runInNewContext(`(${extractProfileFromPage.toString()})`,context);
  const profile=await isolatedExtractor("toutiao");
  assert.equal(profile.platform_user_id,"99587920732");
  assert.equal(profile.username,"找源码网");
  assert.equal(profile.login_detected,true);
  assert.equal(hasReliableAccountIdentity(profile,"toutiao"),true);
});

test("Zhihu account sync extracts the signed-in profile slug, display name and avatar", async () => {
  const vm = require("node:vm");
  const avatar = {
    alt: "",
    currentSrc: "https://pic1.zhimg.com/avatar.jpg",
    getAttribute: (name) => name === "src" ? "https://pic1.zhimg.com/avatar.jpg" : ""
  };
  const accountLink = {
    href: "https://www.zhihu.com/people/tinbao-de-ma-mi-9",
    getAttribute: (name) => name === "href" ? "/people/tinbao-de-ma-mi-9" : "",
    querySelector: () => ({})
  };
  const document = {
    body: { innerText: "tin宝的妈咪" }, title: "tin宝的妈咪 - 知乎", cookie: "", images: [],
    querySelector(selector) {
      if (selector === ".ProfileHeader-name") return { textContent: "tin宝的妈咪" };
      if (selector === "img.Avatar--large") return avatar;
      return null;
    },
    querySelectorAll(selector) { return selector === 'a[href*="/people/"]' ? [accountLink] : []; }
  };
  const context = {
    document,
    location: { href: "https://www.zhihu.com/people/tinbao-de-ma-mi-9", hostname: "www.zhihu.com", pathname: "/people/tinbao-de-ma-mi-9" },
    URL
  };
  const isolatedExtractor = vm.runInNewContext(`(${extractProfileFromPage.toString()})`, context);
  const profile = await isolatedExtractor("zhihu");
  assert.equal(profile.platform_user_id, "tinbao-de-ma-mi-9");
  assert.equal(profile.username, "tinbao-de-ma-mi-9");
  assert.equal(profile.nickname, "tin宝的妈咪");
  assert.equal(profile.avatar_url, "https://pic1.zhimg.com/avatar.jpg");
  assert.equal(profile.login_detected, true);
  assert.equal(hasReliableAccountIdentity(profile, "zhihu"), true);
});

test("Juejin account sync extracts creator identity from the linked profile", async () => {
  const vm = require("node:vm");
  const avatar = {
    alt: "avatar",
    currentSrc: "https://p26-passport.byteacctimg.com/avatar.webp",
    getAttribute: (name) => name === "src" ? "https://p26-passport.byteacctimg.com/avatar.webp" : ""
  };
  const accountLink = {
    href: "https://juejin.cn/user/3524404075038507",
    textContent: "天丁",
    getAttribute: (name) => name === "href" ? "/user/3524404075038507" : "",
    querySelector: () => null
  };
  const avatarLink = { ...accountLink, textContent: "", querySelector: (selector) => selector === "img" ? avatar : null };
  const document = {
    body: { innerText: "创作者中心 天丁" }, title: "创作者中心 - 掘金", cookie: "", images: [],
    querySelector: () => null,
    querySelectorAll(selector) { return selector === 'a[href*="/user/"]' ? [avatarLink, accountLink] : []; }
  };
  const context = {
    document,
    location: { href: "https://juejin.cn/creator/home", hostname: "juejin.cn", pathname: "/creator/home" },
    URL
  };
  const isolatedExtractor = vm.runInNewContext(`(${extractProfileFromPage.toString()})`, context);
  const profile = await isolatedExtractor("juejin");
  assert.equal(profile.platform_user_id, "3524404075038507");
  assert.equal(profile.username, "3524404075038507");
  assert.equal(profile.nickname, "天丁");
  assert.equal(profile.avatar_url, "https://p26-passport.byteacctimg.com/avatar.webp");
  assert.equal(profile.login_detected, true);
  assert.equal(hasReliableAccountIdentity(profile, "juejin"), true);
});

test("Zhihu and Juejin platform names normalize to their account-sync keys", () => {
  assert.equal(normalizePlatform("知乎"), "zhihu");
  assert.equal(normalizePlatform("zhihu"), "zhihu");
  assert.equal(normalizePlatform("掘金"), "juejin");
  assert.equal(normalizePlatform("juejin"), "juejin");
});
