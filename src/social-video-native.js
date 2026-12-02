'use strict';

function readSocialVideoAccount(platform, account, title, ownedYouTubeDraft) {
  const body = document.body?.innerText || '';
  const links = [...document.querySelectorAll('a[href]')].filter(node => /\/(?:reel|reels|video|p)\//.test(node.pathname))
    .map(node => node.origin + node.pathname);
  const flat = text => String(text || '').replace(/\s/g,'').toLowerCase();
  let copy = body + [...document.querySelectorAll('main img[alt],article img[alt]')].map(node => node.alt).join('\n');
  let ready = false;
  if (location.origin !== account.origin) return {ready:false,links:[],duplicate:false};
  if (platform === 'weibo') ready = location.pathname === '/u/' + account.key && String(window.$CONFIG?.uid || '') === account.key
    && body.includes(account.name) && (/全部微博|暂无内容/.test(body) || document.querySelector('article'));
  if (platform === 'youtube') ready = location.pathname.includes('/channel/' + account.key + '/') && body.includes(account.name)
    && Boolean(document.querySelector('#create-icon,ytcp-video-row') || /Channel content|频道内容/.test(body));
  if (platform === 'youtube' && ownedYouTubeDraft) {
    const rows = [...document.querySelectorAll('ytcp-video-row')];
    const own = rows.find(row => [...row.querySelectorAll('a[href]')].some(node => node.pathname === '/video/' + ownedYouTubeDraft + '/edit')
      && /\b(?:Draft|Private)\b|草稿|不公开|私享/.test(row.innerText));
    if (own) copy = rows.filter(row => row !== own).map(row => row.innerText).join('\n');
  }
  if (platform === 'instagram') ready = location.pathname.startsWith('/' + account.key + '/') && body.includes(account.key)
    && /Edit profile|编辑个人主页/.test(body) && (links.length > 0 || /\b0 posts\b|No posts yet|暂无帖子/.test(body));
  if (platform === 'facebook') ready = new URL(location.href).searchParams.get('id') === account.key && body.includes(account.name)
    && /Your reels|你的 Reels/.test(body) && [...document.scripts].some(script => {
      const text = script.textContent;
      const i = text.indexOf('CurrentUserInitialData');
      return i >= 0 && text.slice(i,i+1800).includes('"'+account.key+'"');
    });
  return {ready:!!ready,links:[...new Set(links)],duplicate:Boolean(title && flat(copy).includes(flat(title)))};
}

function readSocialVideoReceipt(platform) {
  const text = document.body?.innerText || '';
  const lines = text.split('\n').map(line => line.trim());
  const message = lines.find(line => ({
    weibo:/^(?:发布成功|视频已上传成功，将在转码后发布(?:，发布进度请查.*)?|视频发布成功|提交审核成功)[。！!]?$/,
    youtube:/^(?:Video published|视频已发布)[.!。！]?$/i,
    facebook:/^(?:Your Post is successfully shared(?: with EVERYONE)?|Your reel has been shared)[.!]?$/i,
    instagram:/^(?:Your reel has been shared|你的 Reels 已分享)[.!。！]?$/i,
  })[platform].test(line));
  let url;
  if (platform === 'youtube') {
    url = [...document.querySelectorAll('a[href]')].map(node => node.href).find(value => /^https:\/\/(?:youtu\.be\/[\w-]{11}|(?:www\.)?youtube\.com\/(?:watch\?v=[\w-]{11}|shorts\/[\w-]{11}))$/.test(value));
    const publishVisible = [...document.querySelectorAll('ytcp-uploads-dialog #done-button,ytcp-uploads-dialog #publish-button')]
      .some(node => node.getClientRects().length && /^(Publish|发布)$/.test(node.innerText.trim()));
    if (!message && url && !publishVisible
      && lines.some(line => /^Video processing|^正在处理视频/.test(line))) return {message:'YouTube 已提交，正在处理视频',url};
  }
  return message ? {message,...(url ? {url} : {})} : null;
}

function markSocialControl({selector, label, scope, type = 'button'}) {
  const visible = node => node.getClientRects().length > 0;
  const roots = scope ? [...document.querySelectorAll(scope)].filter(visible) : [document];
  const candidates = [...new Set(roots.flatMap(root => [...root.querySelectorAll(selector || 'button,[role=button],a,[role=menuitem],tp-yt-paper-item')]))];
  const matches = candidates.filter(node => (type === 'file' || visible(node)) && !node.disabled && node.getAttribute('aria-disabled') !== 'true'
    && (!label || label.some(value => [node.innerText?.trim(),node.getAttribute('aria-label'),node.title].includes(value))));
  if (matches.length !== 1) return false;
  document.querySelectorAll('[data-aigeo-social-video-control]').forEach(node => node.removeAttribute('data-aigeo-social-video-control'));
  matches[0].setAttribute('data-aigeo-social-video-control','1');
  return true;
}

function focusSocialField(selector) {
  const controls = [...document.querySelectorAll(selector)].filter(node => node.getClientRects().length);
  if (controls.length !== 1) return false;
  const field = controls[0];
  field.focus();
  if (field.matches('input,textarea')) field.select();
  else {
    const range = document.createRange(); range.selectNodeContents(field);
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
  }
  return true;
}

function sameCaption(selector, value) {
  const normalize = text => String(text || '').replace(/\u00a0/g,' ').replace(/\u200b/g,'').split('\n').map(line => line.trim()).filter(Boolean).join('\n');
  const field = [...document.querySelectorAll(selector)].find(node => node.getClientRects().length);
  return Boolean(field) && normalize(field.value ?? field.innerText) === normalize(value);
}

const NATIVE = '[data-aigeo-social-video-control="1"]';
const dialog = '[role=dialog]';
const youtubeWizard = 'ytcp-uploads-dialog';
const youtubeTitle = '#title-textarea [role=textbox]';
const youtubeDescription = '#description-textarea [role=textbox]';
const weiboTitle = 'input[placeholder*="填写标题"]';
const weiboCaption = 'textarea[placeholder*="有什么新鲜事"]';
const facebookCaption = '[role=dialog] [role=textbox][aria-label="Describe your reel..."]';
const instagramCaption = '[role=dialog] [contenteditable=true][aria-label="Add a caption..."]';

function readYouTubeTags(tags) {
  const input = document.querySelector('ytcp-free-text-chip-bar input[aria-label="Tags"],ytcp-free-text-chip-bar input[placeholder="Add tag"]');
  const root = input?.closest('ytcp-free-text-chip-bar') || document.querySelector('#tags-container,ytcp-video-tags');
  const current = [...root?.querySelectorAll('ytcp-chip,ytcp-free-text-chip') || []].map(node => node.innerText.trim());
  return tags.every(tag => current.includes(tag));
}

function readMetaAiLabel(facebook, mark = false) {
  const root = [...document.querySelectorAll('[role=dialog]')].find(node=>node.getClientRects().length
    && (facebook ? node.innerText.includes('Reel settings') : node.innerText.includes('New reel')));
  const option = [...root?.querySelectorAll('[role=switch]')||[]].find(node => node.getAttribute('aria-label') === 'Add AI label'
    || node.parentElement?.parentElement?.parentElement?.innerText.trim() === 'Add AI label');
  if (!option) return null;
  if (!mark) return option.checked===true || option.getAttribute('aria-checked')==='true';
  if (!facebook) {option.click();return true;}
  option.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  const rect = option.getBoundingClientRect();
  const x = rect.x + rect.width/2, y = rect.y + rect.height/2;
  return document.elementFromPoint(x,y) === option ? {x,y} : null;
}

async function readMetaCoverPreview(expectedSha256) {
  const root = [...document.querySelectorAll('[role=dialog]')].find(node => node.getClientRects().length
    && /Cover photo|Thumbnail|Trim video|Edit reel/i.test(node.innerText));
  for (const image of root?.querySelectorAll('img') || []) {
    const source = image.currentSrc || image.src;
    if (!image.complete || image.naturalWidth < 150 || !/^(?:blob:|data:image\/)/.test(source)) continue;
    const bytes = await fetch(source).then(response => response.arrayBuffer()).catch(() => null);
    if (!bytes) continue;
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hash = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2,'0')).join('');
    if (hash === expectedSha256) return true;
  }
  return false;
}

function createNativeVideoEditor({page,platform,account,fields,asset,wait,pause}) {
  const text = (pattern,scope) => page.evaluateFunction((source,scope) => {
    const nodes = scope ? [...document.querySelectorAll(scope)].filter(node=>node.getClientRects().length) : [document.body];
    return nodes.some(node=>new RegExp(source,'i').test(node?.innerText || ''));
  },pattern,scope);
  const shown = selector => page.evaluateFunction(selector => [...document.querySelectorAll(selector)].some(node => node.getClientRects().length),selector);
  const mark = options => page.evaluateFunction(markSocialControl,options);
  const choose = async (label,scope,selector,{nativeClick = false} = {}) => {
    const labels = typeof label === 'string' ? [label] : label;
    await wait(() => mark({label:labels,scope,selector}), '找不到平台原生按钮 ' + (labels?.[0] || selector));
    if (nativeClick) {
      const point = await page.evaluateFunction(selector => {
        const button = document.querySelector(selector);
        if (!button) return null;
        button.scrollIntoView({block:'nearest',inline:'nearest'});
        const rect = button.getBoundingClientRect();
        const x = rect.x+rect.width/2;
        const y = rect.y+rect.height/2;
        return button.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
      },NATIVE);
      if (!point) throw new Error('平台原生按钮无法点击');
      await page.click(point.x,point.y);
      return;
    }
    // Intermediate controls can be handled by the site's own DOM event. The
    // final click is still isolated in submit() behind the LG intent gate.
    await page.evaluateFunction(selector => document.querySelector(selector)?.click(),NATIVE);
  };
  const file = async (filename,selector,scope,triggerLabel,onSelect) => {
    await wait(() => mark(triggerLabel ? {selector,scope,label:[triggerLabel]} : {selector,scope,type:'file'}), '找不到平台原生文件选择控件');
    if (triggerLabel) {
      await page.evaluateFunction(selector => document.querySelector(selector)?.scrollIntoView({block:'center',inline:'nearest'}),NATIVE);
      await pause(250);
    }
    onSelect?.();
    try { await page.bridgeCommand('upload',{[triggerLabel ? 'triggerSelector' : 'selector']:NATIVE,files:[filename],timeoutMs:14000},20000); }
    catch (error) { if (!/File selection changed: expected 1 files, selected 0/.test(error.message)) throw error; }
  };
  const edit = async (selector,value,{nativeNewlines = false} = {}) => {
    if (await page.evaluateFunction(sameCaption,selector,value)) return;
    await wait(() => page.evaluateFunction(focusSocialField,selector),'平台文案编辑框未就绪');
    const lines = nativeNewlines ? value.split('\n') : [value];
    for (const [index,line] of lines.entries()) {
      if (index) await page.pressKey('Enter');
      if (line) await page.insertText(line);
    }
    if (!await page.evaluateFunction(sameCaption,selector,value)) throw new Error('平台文案回读与原稿不一致');
  };
  const captionTags = platform === 'instagram' ? fields.tags.slice(0,5) : fields.tags;
  const tagText = captionTags.map(tag => '#'+tag.replace(/\s/g,'')).join(' ');
  const caption = [fields.title,fields.description,tagText].filter(Boolean).join('\n\n');
  const weiboText = [fields.description, fields.aiGenerated ? '本视频包含 AI 生成内容。' : '',
    fields.tags.map(tag => '#'+tag+'#').join(' ')].filter(Boolean).join('\n\n');
  let upload,prepare,verify,submit,canResumeUpload;

  if (platform === 'weibo') {
    const videoInput = 'input[type=file][accept*="video/"]';
    const coverLayer = '.wbpro-layer';
    canResumeUpload = () => page.evaluateFunction(selector => {
      const inputs = document.querySelectorAll(selector);
      return inputs.length === 1 && inputs[0].files.length === 0 && document.body.innerText.includes('拖拽视频到此处也可上传')
        && ![...document.querySelectorAll('input[placeholder*="填写标题"]')].some(node => node.getClientRects().length);
    },videoInput);
    upload = async onSelect => {
      if (!await page.evaluateFunction(() => location.pathname==='/upload/channel')) await page.send('Page.navigate',{url:'https://weibo.com/upload/channel'});
      await wait(() => page.evaluateFunction(key => location.pathname === '/upload/channel' && String(window.$CONFIG?.uid || '') === key,account.key),'微博投稿页账号未就绪');
      try {
        await file(asset.path,'button',null,'上传视频',onSelect);
      } catch (error) {
        if (!/Upload button did not open a file chooser|Native click target unavailable/.test(error.message) || !await canResumeUpload()) throw error;
        const point = await wait(() => page.evaluateFunction(() => {
          const hint = [...document.querySelectorAll('div,span,p')].find(node => node.getClientRects().length &&
            node.childElementCount === 0 && node.innerText.trim() === '拖拽视频到此处也可上传');
          if (!hint) return null;
          hint.scrollIntoView({block:'center'});
          const rect = hint.getBoundingClientRect();
          const x = rect.x+rect.width/2;
          const y = rect.y+rect.height/2;
          return hint.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
        }), '微博原视频的拖拽上传区域未加载');
        const data = {items:[],files:[asset.path],dragOperationsMask:1};
        for (const type of ['dragEnter','dragOver','drop']) await page.send('Input.dispatchDragEvent',{type,...point,data});
      }
    };
    const ready = () => text('上传完成');
    const cover = () => page.evaluateFunction(() => {
      const button = [...document.querySelectorAll('a,button')].find(node => node.innerText.trim() === '上传封面');
      let root = button?.parentElement;
      for (let level=0; root && level<5; level++,root=root.parentElement) {
        const images = [...root.querySelectorAll('img')].filter(image => image.complete && image.naturalWidth >= 250 && /sinaimg\.cn/.test(image.currentSrc || image.src));
        if (images.length === 1) return images[0].currentSrc || images[0].src;
      }
      return '';
    });
    prepare = async (previous,save) => {
      const coverOpen = () => text('编辑封面',coverLayer);
      if (!await coverOpen()) {
        await wait(ready,'微博尚未回读到上传完成',90000);
        await edit(weiboTitle,fields.title);
        await edit(weiboCaption,weiboText);
      }
      if (!previous.cover_url || await cover() !== previous.cover_url) {
        const original = await cover();
        if (!await coverOpen()) await choose('上传封面');
        await wait(coverOpen,'微博编辑封面窗口未打开');
        const preview = () => page.evaluateFunction(async (selector,sha) => {
          const layer = [...document.querySelectorAll(selector)].find(node => node.getClientRects().length && node.innerText.includes('编辑封面'));
          const image = [...layer?.querySelectorAll('img') || []].find(node => node.complete && node.naturalWidth > 250 && node.src.startsWith('blob:'));
          if (!image) return false;
          const buffer = await fetch(image.src).then(response => response.arrayBuffer());
          const digest = await crypto.subtle.digest('SHA-256',buffer);
          return Array.from(new Uint8Array(digest), value=>value.toString(16).padStart(2,'0')).join('') === sha;
        },coverLayer,fields.cover.sha256);
        if (!await preview()) await file(fields.cover.path,'button',coverLayer,'本地上传');
        await wait(preview,'微博封面裁切预览未加载');
        await choose('完成',coverLayer);
        const applied = await wait(async () => {const value=await cover();return value && value!==original && value;},'微博自定义封面未回填');
        previous = {cover_url:applied}; save(previous);
      }
      const original = await page.evaluateFunction(() => [...document.querySelectorAll('label')].some(node =>
        node.innerText.trim() === '原创' && node.querySelector('input[type=radio]')?.checked));
      if (!original) await choose('原创',null,'label');
      const music = fields.category === '音乐';
      const channel = music ? 'MV' : '科技';
      const selectedChannel = () => page.evaluateFunction(channel => [...document.querySelectorAll('.wbpro-select > .woo-box-item-flex')]
        .some(node=>node.getClientRects().length && node.innerText.includes(channel)),channel);
      if (!await selectedChannel()) {
        if (!await shown('.wbpro-select div[class*="_item1_"]')) {
          await choose('请选择合适的频道',null,'.wbpro-select > .woo-box-item-flex');
        }
        await choose(music ? '音乐演出' : '科技数码','.wbpro-select','div[class*="_item1_"],li,[role=option]');
        if (!await selectedChannel()) await choose(channel,'.wbpro-select','div[class*="_item2_"],li,[role=option]');
        await wait(selectedChannel,'微博'+channel+'频道未回读');
      }
      return {...previous,cover_verified:true};
    };
    verify = async evidence => {
      if (!await ready() || !await page.evaluateFunction(sameCaption,weiboTitle,fields.title) || !await page.evaluateFunction(sameCaption,weiboCaption,weiboText)
        || await cover() !== evidence.cover_url || !await text('公开')) throw new Error('微博视频、文案、封面或公开范围未回读一致');
      if (!await mark({label:['发布']})) throw new Error('微博发布按钮尚不可用');
    };
    submit = () => choose('发布');
    return {upload,prepare,verify,submit,canResumeUpload};
  }

  if (platform === 'youtube') {
    const publishButton = '#done-button button,button#done-button,#publish-button button,button#publish-button';
    const publishLabels = ['Publish','发布'];
    const currentDraftId = () => page.evaluateFunction(() => [...document.querySelectorAll('ytcp-uploads-dialog a[href]')]
      .map(node => node.href.match(/^https:\/\/youtu\.be\/([\w-]{11})$/)?.[1]).find(Boolean));
    upload = async onSelect => {
      if (!await text('Drag and drop video files|选择文件',youtubeWizard)) {
        await choose(['Create','创建']);
        await choose(['Upload videos','上传视频']);
      }
      await file(asset.path,'input[type=file][name="Filedata"],ytcp-uploads-file-picker input[type=file],ytcp-uploads-dialog input[type=file]',null,null,onSelect);
    };
    const publicValue = () => page.evaluateFunction(() => document.querySelector('tp-yt-paper-radio-button[name="PUBLIC"]')?.getAttribute('aria-checked') === 'true');
    const next = () => choose(['Next','下一步'],youtubeWizard);
    const selectVisibility = async previous => {
      for (let step=0;step<3 && !await shown('tp-yt-paper-radio-button[name="PUBLIC"]');step++) {await next();await pause(500);}
      if (!await publicValue()) await choose(null,youtubeWizard,'tp-yt-paper-radio-button[name="PUBLIC"]');
      await wait(publicValue,'YouTube 可见范围未设为公开');
      return {...previous,visibility:'public'};
    };
    const thumbnail = () => page.evaluateFunction(() => [...document.querySelectorAll('ytcp-video-thumbnail-editor img,[id*="thumbnail"] img')]
      .filter(node => node.complete&&node.naturalWidth>150&&node.getClientRects().length).map(node=>node.currentSrc||node.src));
    prepare = async (previous,save) => {
      if (previous.fields_written && (await shown('tp-yt-paper-radio-button[name="PUBLIC"]') || !await shown(youtubeTitle))) {
        const draftId = await currentDraftId();
        return selectVisibility({...previous,...(draftId ? {draft_id:draftId} : {})});
      }
      await wait(() => shown(youtubeTitle),'YouTube 视频详情未加载',55000);
      await edit(youtubeTitle,fields.title);
      await edit(youtubeDescription,[fields.description,tagText].filter(Boolean).join('\n\n'));
      await choose(null,youtubeWizard,'tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]');
      if (!await page.evaluateFunction(() => document.querySelector('tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]')?.getAttribute('aria-checked')==='true')) throw new Error('YouTube 儿童受众设置未生效');
      if (!previous.cover_url && fields.cover) {
        const before = await thumbnail();
        await file(fields.cover.path,'ytcp-video-thumbnail-editor input[type=file],input[type=file][accept*="image/"]',youtubeWizard);
        const applied = await wait(async () => (await thumbnail()).find(value=>value && !before.includes(value)), 'YouTube 缩略图未应用');
        previous = {...previous,cover_url:applied}; save(previous);
      }
      const more = await mark({label:['Show more','显示更多'],scope:youtubeWizard});
      if (more) await page.evaluateFunction(s=>document.querySelector(s)?.click(),NATIVE);
      if (fields.aiGenerated) {
        const altered = 'tp-yt-paper-radio-button[name="VIDEO_HAS_ALTERED_CONTENT_YES"]';
        await choose(null,youtubeWizard,altered);
        await wait(() => page.evaluateFunction(selector=>document.querySelector(selector)?.getAttribute('aria-checked')==='true',altered),
          'YouTube 合成内容声明未回读生效');
      }
      const tagsInput = '#tags-container input[type=text],ytcp-video-tags input[type=text],ytcp-free-text-chip-bar input[aria-label="Tags"],ytcp-uploads-dialog input[placeholder="Add tag"]';
      if (fields.tags.length && await shown(tagsInput)) {
        for (const tag of fields.tags) {
          const saved = await page.evaluateFunction(readYouTubeTags,[tag]);
          if (saved) continue;
          await edit(tagsInput,tag);
          await page.pressKey('Enter');
        }
        const matched = await page.evaluateFunction(readYouTubeTags,fields.tags);
        if (!matched) throw new Error('YouTube 原生标签未回读一致');
      }
      if (!await page.evaluateFunction(sameCaption,youtubeTitle,fields.title) || !await page.evaluateFunction(sameCaption,youtubeDescription,[fields.description,tagText].filter(Boolean).join('\n\n'))) throw new Error('YouTube 原稿字段回读失败');
      const draftId = await currentDraftId();
      previous = {...previous,fields_written:true,...(draftId ? {draft_id:draftId} : {})}; save(previous);
      return selectVisibility(previous);
    };
    verify = async evidence => {
      if (!evidence.fields_written || (fields.cover && !evidence.cover_url) || !await publicValue()) throw new Error('YouTube 发布必填字段未回读');
      await wait(() => mark({label:publishLabels,scope:youtubeWizard,selector:publishButton}),'YouTube 发布按钮尚不可用');
    };
    submit = () => choose(publishLabels,youtubeWizard,publishButton,{nativeClick:true});
  }

  if (platform === 'facebook' || platform === 'instagram') {
    const facebook = platform === 'facebook';
    const field = facebook ? facebookCaption : instagramCaption;
    const finalLabel = facebook ? ['Post','发布'] : ['Share','分享'];
    if (facebook) {
      canResumeUpload = () => page.evaluateFunction(account => {
        const route = new URL(location.href);
        const body = document.body?.innerText || '';
        const activeForm = [...document.querySelectorAll('[role=dialog]')].some(node=>node.getClientRects().length
          && /Create reel|Edit reel|Reel settings/i.test(node.innerText));
        const create = [...document.querySelectorAll('button,[role=button],a')].some(node=>node.getClientRects().length
          && [node.innerText?.trim(),node.getAttribute('aria-label')].includes('Create reel'));
        return route.origin===account.origin && route.searchParams.get('id')===account.key && body.includes(account.name)
          && body.includes('Your reels') && create && !activeForm && !document.querySelector('[role=form][aria-label=Reels] input[accept*=video]');
      },account);
    }
    upload = async onSelect => {
      if (facebook) {
        const input = '[role=form][aria-label=Reels] input[type=file][accept*=video]';
        if (!await mark({selector:input,type:'file'})) await choose(['Create reel','创建 Reels']);
        await file(asset.path,input,null,null,onSelect);
      } else {
        const select = '[role=dialog] input[type=file][accept*=video]';
        const open = await mark({selector:select,type:'file'}) || await page.evaluateFunction(() => {
          const controls=[...new Set([...document.querySelectorAll('[aria-label="New post"],[aria-label="Create"]')].map(node=>node.closest('a[role=link]')).filter(Boolean))];
          if (controls.length!==1) return false;
          controls[0].click();return true;
        });
        if (!open) throw new Error('Instagram 新建作品入口未就绪');
        await file(asset.path,select,null,null,onSelect);
        await page.evaluateFunction((selector,name) => {
          const input=document.querySelector(selector);
          if(input?.files?.length===1 && input.files[0].name===name) {
            input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));
          }
        },select,asset.path.split(/[\\/]/).at(-1));
      }
    };
    const publicValue = () => text(facebook ? 'Anyone on or off Facebook|Public' : 'where anyone can see it|anyone can see',dialog);
    const hasVideo = () => page.evaluateFunction(() => [...document.querySelectorAll('[role=dialog] video')].some(node=>node.readyState>=1&&node.videoWidth>0)
      || !!document.querySelector('[role=dialog] [aria-label="Pause video"],[role=dialog] [aria-label="Mute"]'));
    const requestedAi = fields.aiGenerated === true;
    const checkAiLabel = !facebook || requestedAi;
    const prepareCover = async (previous,save) => {
      if (!fields.cover || previous.cover_sha256 === fields.cover.sha256) return previous;
      const selector = '[role=dialog] input[type=file][accept*=image]:not([accept*=video])';
      if (!await mark({selector,type:'file'})) {
        if (fields.requireCover) throw new Error(platform+' Reel 编辑器没有可用的自定义封面入口');
        return previous;
      }
      await file(fields.cover.path,selector);
      if (fields.requireCover) {
        await wait(() => page.evaluateFunction(readMetaCoverPreview,fields.cover.sha256),platform+' 自定义封面未在编辑器预览中回读');
        previous = {...previous,cover_sha256:fields.cover.sha256};
      } else previous = {...previous,cover_selection:true};
      save(previous);
      return previous;
    };
    const aiMatches = async () => {
      const state = await page.evaluateFunction(readMetaAiLabel,facebook);
      return state === requestedAi || (!requestedAi && state == null);
    };
    const setAi = async () => {
      if (!await aiMatches()) {
        const control = await wait(() => page.evaluateFunction(readMetaAiLabel,facebook,true),platform+' AI 声明控件未就绪');
        if (facebook) await page.click(control.x,control.y);
        await wait(aiMatches,platform+' AI 声明未生效');
      }
    };
    prepare = async (previous,save) => {
      if (!await shown(field)) {
        if (facebook) {
          if (!await text('Trim video',dialog)) {await wait(() => text('Replace video',dialog),'Facebook 原生视频上传未完成',70000); await choose('Next',dialog);}
          await wait(() => text('Trim video',dialog),'Facebook 原生剪辑页未加载');
          if (fields.requireCover) previous = await prepareCover(previous,save);
          await choose('Next',dialog);
        } else {
          if (!await text('Cover photo|Trim|Edit',dialog)) {await wait(() => text('Crop',dialog),'Instagram 原生裁切页未加载',65000);await choose('Next',dialog);}
          await wait(() => text('Cover photo|Trim|Edit',dialog),'Instagram 原生剪辑页未加载');
          previous = await prepareCover(previous,save);
          await choose('Next',dialog);
        }
      }
      await wait(() => shown(field),platform+' 发布文案框未就绪');
      await edit(field,caption,{nativeNewlines:!facebook});
      if (checkAiLabel) await setAi();
      if (facebook && !await publicValue()) {
        await choose(['Friends\nYour Facebook friends','Friends','Select audience'],dialog);
        await choose('Public',dialog,'span,button,[role=radio]');
        const done = await mark({label:['Done'],scope:dialog});
        if (done) await page.evaluateFunction(s=>document.querySelector(s)?.click(),NATIVE);
      }
      await wait(publicValue,platform+' 发布对象未回读为公开');
      const evidence = {...previous,caption_verified:true,visibility:'public'};
      if (checkAiLabel) evidence.ai_statement_verified = true;
      else delete evidence.ai_statement_verified;
      return evidence;
    };
    verify = async evidence => {
      if (fields.requireCover && (!fields.cover || evidence.cover_sha256 !== fields.cover.sha256)) {
        throw new Error(platform+' 指定的 Reel 封面未核实，保留原稿');
      }
      if (!await page.evaluateFunction(sameCaption,field,caption) || !await publicValue() || !await hasVideo()
        || (checkAiLabel && !await aiMatches())) throw new Error(platform+' 视频、正文、公开范围或所需声明未回读一致');
      if (!await verifyButton(finalLabel,dialog)) throw new Error(platform+' 投稿按钮尚不可用');
    };
    submit = () => choose(finalLabel,dialog,undefined,{nativeClick:!facebook});
  }
  const verifyButton = (labels,scope) => mark({label:labels,scope});
  return {upload,prepare,verify,submit,canResumeUpload};
}

module.exports = {readSocialVideoAccount,readSocialVideoReceipt,createNativeVideoEditor};
