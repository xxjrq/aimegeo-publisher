const fs = require("fs");
const crypto = require("crypto");
const http = require("http");
const https = require("https");
const os = require("os");
const path = require("path");
const easyWebBridge = require("./easy-webbridge-client");
const { protectNativeOutcome,normalizePreparationFailure,normalizeLocalPreparationError,classifyPublication, classifyDispatchedPublication, safePublicationResult, submissionAlreadyStarted, describePublicationStatus } = require("./selfmedia-publication-policy");
const { resolveAdapter } = require("./adapter-registry");
const { recordLesson } = require("./learning-store");
const { selectCsdnTags } = require("./selfmedia/csdn-tags");
const {readCsdnPublicationOutcome, csdnDailyLimitResult} = require('./selfmedia/csdn-publication-outcome');
const {preflightCsdnBodyLogoFiles, uploadCsdnBodyLogoOnce, renderCsdnMappedMarkdown, buildCsdnArticleMediaExpectation, preflightCsdnArticleMediaFiles, uploadCsdnArticleMediaOnce, renderCsdnArticleMediaMarkdown, buildCsdnImportedImageExpectation} = require('./selfmedia/csdn-body-images');
const { clickXhsSubmitOnce } = require("./selfmedia/xiaohongshu/xhs-submit-button");
const { getEnvironmentControl } = require("./environment-client");
const { uploadXhsNativeImageOnce } = require('./selfmedia/xiaohongshu/xhs-native-image-upload');
const { closeTarget, connectPage, connectTargetPage, getPages, openPage, selectTaskTabForNativeUpload } = require("./cdp-client");
const { publishGithubGist } = require("./github-gist-publisher");
const { runXiaohongshuImagePublishFlow, readXhsEditorMode, selectXhsPublicationRoute } = require("./selfmedia/xiaohongshu/xiaohongshu-workflow");
const {runXhsLongArticlePublishFlow, prepareXhsLongResumeTarget, sourceImageFiles} = require('./selfmedia/xiaohongshu/xhs-long-article');
const {extractProfileFromPage, normalizeProfile, hasReliableAccountIdentity} = require('./platform-account-sync');
const {readXhsPublisherIdentity} = require('./selfmedia/xiaohongshu/xhs-publisher-identity');
const {resolveLocalImageURL} = require('./local-image-source');
const { rejectRemovedPlatform, normalizeContentType } = require('./publish-content');
const { runVideoPublish } = require('./video-publisher');
const {isPublicationRehearsal,recordPublicationRehearsalRuntime}=require('./selfmedia/publication-rehearsal');
const {beginBackgroundVideoRendering:beginBackgroundRendering}=require('./background-video-rendering');
const { captureToutiaoLayout, requireToutiaoLayoutBeforeSubmit } = require('./selfmedia/toutiao-layout');
const {prepareVerifiedToutiaoCover, requireVerifiedToutiaoCover} = require('./selfmedia/toutiao-cover');

const {publishZhihuArticle,assertZhihuPreparedResume,assertZhihuBodyImageResume} = require("./selfmedia/zhihu-publisher");
const {publishJuejinArticle} = require("./selfmedia/juejin-publisher");
const {publishBaijiahaoNativeArticle,assertBaijiahaoNativeIdentity,BAIJIAHAO_ACCOUNT_URL,isBaijiahaoSavedDraftRuntimeBinding,requireBaijiahaoEmptyNavigationResume,requireBaijiahaoLivePrewriteResume,closeBaijiahaoIdentityPage,readBaijiahaoVerifiedIdentityCheckpoint} = require("./selfmedia/baijiahao-native");
const {publishCnblogsArticle,assertCnblogsEditorIdentity} = require("./selfmedia/cnblogs-publisher");
const {publishWeiboArticle,assertWeiboEditorIdentity,assertWeiboNativeResumeTarget,assertWeiboPreparedBodyTarget} = require("./selfmedia/weibo-publisher");
const {createPublicationObserver} = require('./selfmedia/publication-observer');
const { reconnectTargetPage, reconnectOwnedTargetReadOnly, normalizeSelfMediaPlatform, pendingSubmissionReceipt, markdownToParagraphs, escapeHTML, firstNonEmpty, collectSelfMediaImageSources, normalizeImageList, uniqueStrings, captureEvidenceScreenshot, ensureEvidenceDir, sleep, clickVisibleText, evaluateFunctionWithTimeout, captureEditorState, normalizePlatformTitle, isDryRunPayload, summarizeImageUpload } = require('./selfmedia/shared/publish-utils');
const { ensureArticleImages, ensureArticleImageAssets } = require('./selfmedia/shared/article-media');
const { assertPublisherIdentity } = require('./selfmedia/shared/publisher-identity');
const { fillBilibiliEditor, isBilibiliNewEditor, ensureCustomCoverEnabledIfNeeded, applyCoverAndVerify, submitBilibili } = require('./selfmedia/bilibili-publisher');
const { assertCsdnNativeEditorIdentity, fillCsdnEditor, importCsdnMarkdownOnce, captureCsdnMarkdownState, resolveCsdnUpdateTarget, validateCsdnUpdateRequest, buildCsdnEditURL, isCsdnEditorTarget, assertCsdnEditorTarget, assertCsdnUpdateAccount, compareCsdnPublicReadback, csdnMarkdownToPlainText, csdnMarkdownBodyText, completeCsdnUpdateSubmission, readbackCsdnUpdatedArticle, restoreCsdnImportedTitle, submitCsdn, locateCsdnPublishConfirm, ensureCsdnCreationStatement, clickCsdnNativePublish, prepareCsdnPublishModal, ensureCsdnPublishModalCover, confirmCsdnCoverCrop, closeCsdnCoverCropIfOpen, buildCsdnBodyImageExpectation } = require('./selfmedia/csdn-publisher');
const { safeToutiaoUploadError, readToutiaoNativeUploadState, selectPublicationTaskTab, uploadToutiaoBodyImagesOnce, uploadArticleImages, closeBlockingUploadDialog, confirmImageUploadDialog, waitForImageUploadDialog, shouldSkipToutiaoUploadConfirmation } = require('./selfmedia/image-upload');
const { setToutiaoOriginalTitle, fillToutiaoEditor, submitToutiao, enterToutiaoNativePreview, queryToutiaoStatus, confirmToutiaoPublish, toutiaoMarkdownToRichTextHTML, buildToutiaoMarkdownFormatExpectation, createToutiaoFlowLogger, buildToutiaoImagePlan, validateToutiaoImageAssets, buildToutiaoExpectedImageState, describeToutiaoMissingType, evaluateToutiaoPostcheckResult } = require('./selfmedia/toutiao-publisher');
const { readXiaohongshuProfile, switchToLongArticleEditor, fillXiaohongshuEditor, waitForXiaohongshuPublishedURL } = require('./selfmedia/xiaohongshu/xhs-editor');
const { fillBaijiahaoEditor, saveBaijiahaoDraft } = require('./selfmedia/baijiahao-editor');
const { fillQiehaoEditor, submitQiehao } = require('./selfmedia/qiehao-publisher');

const SELF_MEDIA_TARGETS = {
  weibo: {label:"微博",url:"https://card.weibo.com/article/v5/editor#/draft"},
  cnblogs: {label:"博客园",url:"https://i.cnblogs.com/posts/edit"},
  zhihu: {label:"知乎",url:"https://www.zhihu.com/creator"},
  juejin: {label:"掘金",url:"https://juejin.cn/creator/home"},
  bilibili: {
    label: "B站",
    url: "https://member.bilibili.com/platform/upload/text/new-article"
  },
  toutiao: {
    label: "头条",
    url: "https://mp.toutiao.com/profile_v4/graphic/publish?from=toutiao_pc"
  },
  baijiahao: {
    label: "百家号",
    url: "https://baijiahao.baidu.com/builder/rc/edit?type=news"
  },
  csdn: {
    label: "CSDN",
    url: "https://editor.csdn.net/md/"
  },
  xiaohongshu: {
    label: "小红书",
    url: "https://creator.xiaohongshu.com/publish/publish?from=menu&target=image"
  },
  douyin: {
    label: "抖音",
    url: "https://creator.douyin.com/creator-micro/content/post/article?enter_from=publish_page&media_type=article&type=new"
  },
  qiehao: {
    label: "企鹅号",
    url: "https://om.qq.com/main/creation/article"
  },
  github: {
    label: "GitHub",
    url: "https://gist.github.com/"
  }
};

class PublishService {
  constructor(config) {
    this.config = config || {};
  }

  async publishPreparedArticle(job,proof) {
    const payload=job.payload||{},platform=normalizeSelfMediaPlatform(payload.platform),hash=crypto.createHash('sha256').update(payload.content_markdown||'').digest('hex');
    const uid=platform==='cnblogs'?firstNonEmpty(payload.username,payload.platform_user_key):String(payload.platform_user_id||'');
    const originalFailed=proof?.original_failed_job_verified===true&&Number.isSafeInteger(proof.source_job_id)&&proof.source_job_id>0&&proof.source_job_id<job.lease_job_id&&(platform==='zhihu'&&(proof.native_ready_before_identity_failure_verified===true||proof.native_complete_body_before_cover_verified===true||proof.native_empty_body_with_retained_inline_verified===true)||platform==='cnblogs'&&proof.completed_layout_before_capture===true||platform==='csdn'&&(proof.inline_scratch_before_body_verified===true||proof.prepared_modal_before_submit_verified===true||proof.expired_native_daily_rejection_verified===true));
    if(!['csdn','cnblogs','toutiao','zhihu'].includes(platform)||(proof?.source_job_id!==null&&!originalFailed)||proof.task_id!==job.record_id||proof.source_article_id!==payload.source_article_id||proof.account_id!==payload.publish_account_id||!uid||proof.uid!==uid||proof.body_sha256!==hash||proof.assets_sha256!==payload.source_assets_sha256||typeof job.beforeSubmit!=='function')throw Error('原准备稿正式承接绑定不符');
    const control=await getEnvironmentControl(payload),owner=easyWebBridge.resolveControlHandle(control.http),target=(await getPages(control.http)).find(t=>Number(t.id)===proof.tab_id&&t.groupId===proof.group_id&&t.url===proof.url);
    if(!target)throw Error('原准备稿任务页缺失，未覆盖或新建');
    if(proof.runtime_owned){owner.ownedTabIds.add(proof.tab_id);owner.ownedGroupIds.add(proof.group_id);}
    const page=await connectTargetPage(control.http,target,10000);page.abortSignal=job.signal;let result,finalGateReached=false;const originalBeforeSubmit=job.beforeSubmit;
    // These prepared editors remain in background tabs. Their native MAIN DOM
    // path works without the stale CDP execution context left by a prior page.
    if(typeof page.bridgeCommand==='function')page.evaluateFunction=(fn,...args)=>page.bridgeCommand('evaluate',{world:'MAIN',code:`(${fn.toString()})(...${JSON.stringify(args)})`});
    job.beforeSubmit=async()=>{finalGateReached=true;return originalBeforeSubmit.call(job);};
    const evidenceDir=ensureEvidenceDir(platform,job.id),article={title:payload.article_title,content:payload.content_markdown,summary:String(payload.summary||''),imagePaths:[proof.cover.path,proof.inline.path]};
    let preparedIdentityTarget,preparedIdentityPage;
    const assertIdentity=async()=>{
      if(platform!=='zhihu')return platform==='csdn'?assertCsdnNativeEditorIdentity(page,uid):assertPublisherIdentity(page,platform,payload);
      if(!preparedIdentityPage){preparedIdentityTarget=await openPage(control.http,'https://www.zhihu.com/people/'+encodeURIComponent(uid));preparedIdentityPage=await connectTargetPage(control.http,preparedIdentityTarget,10000);await sleep(1500);}
      return assertPublisherIdentity(preparedIdentityPage,platform,payload);
    };
    try{
      if(!proof.saved_draft_url)await assertIdentity();
      if(platform==='csdn'){
        let expectation;
        if(proof.inline_scratch_before_body_verified===true){
          const current=await page.evaluateFunction(()=>({title:document.querySelector('.article-bar__title--input')?.value,body:document.querySelector('.editor__inner')?.textContent}));
          if(current.title!==proof.expected_native_title||crypto.createHash('sha256').update(current.body||'').digest('hex')!==proof.scratch_body_sha256)throw Error('CSDN 原配图准备稿变化，未重贴或重传');
          expectation=buildCsdnBodyImageExpectation(payload,article.content);
          const filled=await fillCsdnEditor(page,article.title,article.content,article.imagePaths,{bodyImageExpectation:expectation,allowNewPageFallback:false,retainedBodyImageMapping:proof.upload_mapping});
          if(!filled?.ok)throw Error(filled?.message||'CSDN 原已上传正文图接续失败');
          expectation=filled.bodyImageExpectation;
        }
        const native=article.content.replace(proof.source_inline_url,proof.native_inline_url),observed=await captureCsdnMarkdownState(page,native,article.title);
        if(!observed.ok)throw Error('CSDN原保存稿全文或标题变化，未重贴');
        if(proof.pending_body_crop_url)await closeCsdnCoverCropIfOpen(page,proof.pending_body_crop_url);
        let retainedCoverURL=proof.native_cover_url;
        if(proof.pending_original_cover_crop===true){
          const image=await page.evaluateFunction(async()=>{const visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).display!=='none',crops=[...document.querySelectorAll('.vue-image-crop-upload')].filter(visible),i=crops.length===1?crops[0].querySelector('.vicp-img'):null;if(!i?.complete||!i.naturalWidth)return null;const bytes=await(await fetch(i.src)).arrayBuffer();return{sha256:[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join(''),width:i.naturalWidth,height:i.naturalHeight};});
          if(image?.sha256!==proof.cover.sha256||!await confirmCsdnCoverCrop(page))throw Error('CSDN原已读入封面未通过单次原生确认');
          for(let i=0;i<25;i++){
            const cover=await page.evaluateFunction(()=>{const visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).display!=='none',crops=[...document.querySelectorAll('.vue-image-crop-upload')].filter(visible),images=[...document.querySelectorAll('.modal img.preview')].filter(i=>i.getAttribute('src')&&i.complete&&i.naturalWidth>0);return{crop:crops.length,url:images.length===1?images[0].getAttribute('src'):''};});
            if(!cover.crop&&cover.url){retainedCoverURL=cover.url;break;}await sleep(200);
          }
          if(!retainedCoverURL)throw Error('CSDN原封面确认后未加载，未重传');
          fs.writeFileSync(path.join(evidenceDir,'csdn-cover-selected.json'),JSON.stringify({reused_original_file:true,original_sha256:image.sha256,src:retainedCoverURL,native_confirm_count:1}),{mode:0o600});
        }
        fs.writeFileSync(path.join(evidenceDir,'prepared-source-binding.json'),JSON.stringify({...proof,current_job_id:job.lease_job_id,no_body_paste:proof.inline_scratch_before_body_verified!==true,no_inline_upload:true,no_cover_upload:!proof.first_cover_upload_required&&proof.inline_scratch_before_body_verified!==true,...(proof.inline_scratch_before_body_verified?{first_full_body_import:true,first_cover_upload:true}:proof.first_cover_upload_required?{first_cover_upload:true}:{})}),{mode:0o600});
        const r=await submitCsdn(page,article.title,evidenceDir,proof.cover.path,control.http,target,firstNonEmpty(payload.username,payload.platform_user_key,payload.account_name),payload.selected_tags||payload.tags||[],async()=>{await assertIdentity();await job.beforeSubmit();},false,expectation?{content:native,expectation}:null,{summary:article.summary,aiStatement:payload.ai_statement,reusePreparedModal:!expectation,...(retainedCoverURL?{existingCoverURL:retainedCoverURL}:{})});
        result={...r,platform:'CSDN',status:r.success?'submitted':r.submission_uncertain?'submission_unknown':'failed',...(r.success?{submit_count:1}:{})};
      }else if(platform==='zhihu'){
        result=await require('./selfmedia/zhihu-publisher').publishZhihuPreparedArticle(page,article,{job,evidenceDir,assertIdentity},proof);
      }else if(platform==='toutiao'){
        if(proof.source_job_id!==null||!proof.prepared||proof.task_record?.id!==job.record_id)throw Error('头条零作业原准备稿证明缺失');
        fs.writeFileSync(path.join(evidenceDir,'prepared-source-binding.json'),JSON.stringify({...proof,current_job_id:job.lease_job_id,no_body_paste:true,no_inline_upload:true,no_cover_upload:true}),{mode:0o600});
        result=await this.resumePreparedToutiaoArticle({page,task:proof.task_record,account:{id:proof.account_id,user_id:proof.user_id,payload},source:this.config.publicationSourceRecord,prepared:proof.prepared,cover:proof.cover,retainedCoverProof:proof.native_cover_proof,beforeSubmit:()=>job.beforeSubmit(),evidenceDir});
      }else{
        const cnblogs=require('./selfmedia/cnblogs-publisher');
        result=proof.saved_draft_url?await cnblogs.resumeCnblogsSavedPreparedArticle(page,article,{job,evidenceDir,assertIdentity,proof}):proof.restore_native_body?await cnblogs.restoreCnblogsPreparedArticle(page,article,{job,evidenceDir,assertIdentity,proof}):await cnblogs.resumeCnblogsPreparedArticle(page,article,{job,evidenceDir,assertIdentity,previousEvidenceDir:proof.native_directory});
      }
      return result;
    }catch(error){
      if(finalGateReached)throw error;
      result={success:false,status:'failed',platform,message:error.message,submit_count:0,submission_uncertain:false,requires_user_action:false,manual_publish:false,pre_submit_failure_verified:true,evidenceDir};return result;
    }finally{job.beforeSubmit=originalBeforeSubmit;job.preserveTaskPageOnPublicationFailure=!result?.success;try{await preparedIdentityPage?.close();if(preparedIdentityTarget)await closeTarget(control.http,preparedIdentityTarget.id);}catch(error){job.cleanup_warning=[job.cleanup_warning,'原身份页清理未完成：'+error.message].filter(Boolean).join('；');job.preserveTaskPageOnPublicationFailure=true;}finally{await cleanupPublishingControl(page,control,job);}}
  }

  async publishWeiboPreparedRehearsal(job,proof) {
    if(proof.source_job_id!==null||proof.task_id!==job.record_id||proof.source_article_id!==job.payload.source_article_id||proof.account_id!==job.payload.publish_account_id||proof.uid!==String(job.payload.platform_user_id))throw Error('微博原准备稿正式绑定不符');
    const native=require('./selfmedia/weibo-publisher'),control=await getEnvironmentControl(job.payload),owner=easyWebBridge.resolveControlHandle(control.http),target=(await getPages(control.http)).find(t=>Number(t.id)===proof.tab_id&&t.groupId===proof.group_id&&t.url===proof.url);
    if(!target)throw Error('微博原保存稿页缺失，未重建稿件');
    if(proof.runtime_owned){owner.ownedTabIds.add(proof.tab_id);owner.ownedGroupIds.add(proof.group_id);}
    const page=await connectTargetPage(control.http,target,10000);page.abortSignal=job.signal;let result;
    if(typeof page.bridgeCommand==='function')page.evaluateFunction=(fn,...args)=>page.bridgeCommand('evaluate',{world:'MAIN',code:`(${fn.toString()})(...${JSON.stringify(args)})`});
    const assertIdentity=()=>native.assertWeiboEditorIdentity(page,{userId:proof.uid,nickname:job.payload.nickname||job.payload.account_name});
    try{result=await native.publishWeiboPreparedRehearsal(page,{title:job.payload.article_title,content:job.payload.content_markdown},{job,evidenceDir:ensureEvidenceDir('weibo',job.id),assertIdentity,review:this.config.weiboNativeReview},proof);return result;}
    finally{job.preserveTaskPageOnPublicationFailure=!result?.success;await cleanupPublishingControl(page,control,job);}
  }

  async publishBaijiahaoPreparedRehearsal(job,proof) {
    const native=require('./selfmedia/baijiahao-native');
    native.requireBaijiahaoNativeJob(job,{title:job.payload.article_title,content:job.payload.content_markdown},this.config.baijiahaoNativeReview);
    const proofJob=Number(proof?.source_job_id);
    const priorLease=Number.isSafeInteger(proofJob)&&proofJob>0&&Number(job.lease_job_id)>proofJob;
    const coverRepair=proof?.cover_only_repair_verified===true&&priorLease;
    const savedWait=proof?.saved_ready_after_wait_verified===true&&priorLease&&/^\d+$/.test(String(proof.draft_id))&&proof.original_directory;
    if(proof?.task_id!==job.record_id||proof.source_article_id!==job.payload.source_article_id||proof.account_id!==job.payload.publish_account_id||proof.source_job_id!==null&&!coverRepair&&!savedWait)throw Error('百家号预演正式任务绑定不符');
    const control=await getEnvironmentControl(job.payload),owner=easyWebBridge.resolveControlHandle(control.http),target=(await getPages(control.http)).find(t=>Number(t.id)===proof.tab_id&&t.groupId===proof.group_id&&t.url===proof.url);
    if(!target)throw Error('百家号原保存草稿页缺失，未新建稿件');
    if(proof.runtime_owned){owner.ownedTabIds.add(proof.tab_id);owner.ownedGroupIds.add(proof.group_id);}
    const page=await connectTargetPage(control.http,target,10000);page.abortSignal=job.signal;let identity,result;
    if(savedWait&&typeof page.bridgeCommand==='function')page.evaluateFunction=(fn,...args)=>page.bridgeCommand('evaluate',{world:'MAIN',code:`(${fn.toString()})(...${JSON.stringify(args)})`});
    const expected={userId:job.payload.platform_user_id,nickname:job.payload.nickname||job.payload.account_name,avatar:job.payload.publish_account_avatar||job.payload.avatar_url};
    const identityTarget=await openPage(control.http,BAIJIAHAO_ACCOUNT_URL);let identityPage;
    try{
      identityPage=await connectTargetPage(control.http,identityTarget,10000);identity=await native.assertBaijiahaoNativeIdentity(identityPage,expected);
    }finally{await identityPage?.close();await native.closeBaijiahaoIdentityPage({close:()=>closeTarget(control.http,identityTarget.id),readTabs:()=>getPages(control.http),identity,owned:owner.ownedTabIds.has(Number(identityTarget.id)),targetId:identityTarget.id});}
    const verifiedAt=Date.now(),assertIdentity=async()=>{
      const observed=await page.bridgeCommand('evaluate',{world:'MAIN',code:'({url:location.href,avatars:[...document.images].filter(n=>n.alt==="头像"&&n.src.includes("/bjh/portrait/")).map(n=>n.currentSrc||n.src),challenge:/百度安全验证|请完成安全验证|拖动左侧滑块/.test(document.body?.innerText||"" )})'});
      const key=v=>{const u=new URL(v);return u.origin+u.pathname;};
      if(Date.now()-verifiedAt>10*60000||observed.url!==proof.url||observed.challenge||!observed.avatars?.length||new Set(observed.avatars.map(key)).size!==1||key(observed.avatars[0])!==key(identity.avatar))throw Error('百家号原保存稿账号连续性不符，未提交');
      return identity;
    };
    try{
      await assertIdentity();
      const evidenceDir=ensureEvidenceDir('baijiahao',job.id),article={title:job.payload.article_title,content:job.payload.content_markdown,summary:job.payload.summary};
      if(savedWait){const map=JSON.parse(fs.readFileSync(path.join(proof.original_directory,'baijiahao-inline-map.json')));result=await native.resumeBaijiahaoPreparedArticle(page,article,{job,evidenceDir,identity,assertIdentity,review:this.config.baijiahaoNativeReview},{...proof.inline,source_url:map.source_url},proof.cover.path,proof.cover.sha256,{original_job_id:proofJob,job_id:job.lease_job_id,task_id:job.record_id,tab_id:proof.tab_id,group_id:proof.group_id,draft_id:proof.draft_id,final_submit_count:0,saved_ready_after_wait_verified:true});return result;}
      result=await (coverRepair?native.publishBaijiahaoCoverOnlyRepair:native.publishBaijiahaoPreparedRehearsal)(page,article,{job,evidenceDir,identity,assertIdentity,review:this.config.baijiahaoNativeReview},proof);return result;
    }finally{job.preserveTaskPageOnPublicationFailure=!result?.submitted;await cleanupPublishingControl(page,control,job);}
  }

  async resumeBaijiahaoPreparedArticle(job,prepared) {
    const native=require('./selfmedia/baijiahao-native');
    native.requireBaijiahaoNativeJob(job,{title:job.payload.article_title,content:job.payload.content_markdown},this.config.baijiahaoNativeReview);
    const beforeSave=prepared?.phase==='cover_selected_before_save'&&prepared.draft_id==null
      &&Number.isSafeInteger(prepared.original_job_id)&&prepared.original_job_id<job.lease_job_id
      &&/^[a-f0-9]{64}$/.test(prepared.cover_selection_sha256||'');
    const checkpointOnly=prepared?.phase==='complete_body_before_save'&&prepared.checkpoint_only===true&&prepared.draft_id==null
      &&Number.isSafeInteger(prepared.original_job_id)&&prepared.original_job_id<job.lease_job_id;
    if((prepared?.checkpoint_only===true||prepared?.phase==='complete_body_before_save')&&!checkpointOnly)throw Error('百家号同作业尾段证明不符');
    if(prepared?.job_id!==job.lease_job_id||prepared.task_id!==job.record_id||!Number.isSafeInteger(prepared.tab_id)
      ||!Number.isSafeInteger(prepared.group_id)||!(/^\d+$/.test(prepared.draft_id)||beforeSave||checkpointOnly)||prepared.final_submit_count!==0)throw Error('百家号同作业尾段证明不符');
    const baseEvidenceDir=path.join(os.homedir(),'aigeo-client/evidence/self-media/baijiahao-geo-publication-job-'+job.lease_job_id);
    const interruptedReview=prepared.resume_evidence_suffix==='interrupted-ready'&&!prepared.original_job_id&&/^\d+$/.test(prepared.draft_id);
    if(prepared.resume_evidence_suffix&&!interruptedReview)throw Error('百家号同作业恢复证据目录不符');
    const evidenceDir=interruptedReview?path.join(baseEvidenceDir,'interrupted-ready'):baseEvidenceDir;
    if(interruptedReview)fs.mkdirSync(evidenceDir,{recursive:true,mode:0o700});
    if(fs.existsSync(path.join(evidenceDir,'baijiahao-submit-intent.json')))throw Error('百家号已有最终意图，禁止续交');
    const sourceEvidenceDir=prepared.original_job_id?path.join(os.homedir(),'aigeo-client/evidence/self-media/baijiahao-geo-publication-job-'+prepared.original_job_id):baseEvidenceDir;
    if(prepared.original_job_id&&(!Number.isSafeInteger(prepared.original_job_id)||prepared.original_job_id>=job.lease_job_id))throw Error('百家号原失败作业绑定不符');
    const control=await getEnvironmentControl(job.payload),owner=easyWebBridge.resolveControlHandle(control.http);
    const url='https://baijiahao.baidu.com/builder/rc/edit?type=news'+(beforeSave||checkpointOnly?'':'&article_id='+prepared.draft_id);
    const target=(await getPages(control.http)).find(t=>Number(t.id)===prepared.tab_id&&t.groupId===prepared.group_id&&t.url===url);
    if(!target)throw Error('百家号同作业原稿页变化');
    owner.session='aigeo-baijiahao-prepared-'+job.lease_job_id;owner.ownedTabIds.add(prepared.tab_id);owner.ownedGroupIds.add(prepared.group_id);
    const page=await connectTargetPage(control.http,target,10000);page.abortSignal=job.signal;
    const expected={userId:job.payload.platform_user_id,nickname:job.payload.nickname||job.payload.account_name,avatar:job.payload.publish_account_avatar||job.payload.avatar_url};
    const assertIdentity=async()=>{
      const identityTarget=await openPage(control.http,BAIJIAHAO_ACCOUNT_URL);let identityPage,identity;
      try{identityPage=await connectTargetPage(control.http,identityTarget,10000);identity=await native.assertBaijiahaoNativeIdentity(identityPage,expected);return identity;}
      finally{await identityPage?.close();await native.closeBaijiahaoIdentityPage({close:()=>closeTarget(control.http,identityTarget.id),readTabs:()=>getPages(control.http),identity,owned:owner.ownedTabIds.has(Number(identityTarget.id)),targetId:identityTarget.id,evidenceDir});}
    };
    try{
      const cover=JSON.parse(fs.readFileSync(path.join(sourceEvidenceDir,'baijiahao-cover-upload-intent.json'))),upload=JSON.parse(fs.readFileSync(path.join(sourceEvidenceDir,'baijiahao-inline-upload-intent.json')));
      const article={title:job.payload.article_title,content:job.payload.content_markdown,imagePaths:[cover.path,upload.path]};
      const inline=require('./selfmedia/zhihu-publisher').importedInlineFile(job,article),identity=await assertIdentity();
      if(!inline)throw Error('百家号原图绑定缺失');
      return await native.resumeBaijiahaoPreparedArticle(page,article,{job,evidenceDir,review:this.config.baijiahaoNativeReview,identity,assertIdentity},inline,cover.path,cover.source_sha256,{...prepared,...(interruptedReview?{source_evidence_dir:baseEvidenceDir}:{})});
    }finally{await page.close();}
  }

  async resumeBaijiahaoAfterCover(job) {
    const live=job?.payload?.baijiahao_live_prewrite_resume;
    if(live&&job?.payload?.platform==='baijiahao'&&job.payload.baijiahao_saved_draft_resume==null
      &&Number(job.lease_job_id)===Number(live.lease_job_id)&&/^\d+$/.test(String(live.draft_id||''))){
      // Same-job tail continuation after the cover was already uploaded. The
      // live resume record must carry the full binding of the drafted page.
      const lease=Number(job.lease_job_id);
      if(!Number.isSafeInteger(lease)||lease<=0||!Number.isSafeInteger(Number(live.tab_id))||Number(live.tab_id)<=0
        ||!Number.isSafeInteger(Number(live.group_id))||Number(live.group_id)<0||!live.session
        ||live.task_id!==job.record_id||live.source_article_id!==job.payload.source_article_id
        ||live.account_id!==job.payload.publish_account_id)throw Error('百家号同作业尾段绑定不符');
      const evidenceDir=path.join(os.homedir(),'aigeo-client/evidence/self-media/baijiahao-geo-publication-job-'+lease),control=await getEnvironmentControl(job.payload),owner=easyWebBridge.resolveControlHandle(control.http);
      owner.session=live.session;owner.ownedTabIds.add(Number(live.tab_id));owner.ownedGroupIds.add(Number(live.group_id));
      const target=(await getPages(control.http)).find(t=>Number(t.id)===Number(live.tab_id)&&t.groupId===Number(live.group_id)&&t.url==='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+live.draft_id);if(!target)throw Error('百家号原稿页变化');
      const page=await connectTargetPage(control.http,target,10000);page.abortSignal=job.signal;
      try{
        const native=require('./selfmedia/baijiahao-native'),cover=JSON.parse(fs.readFileSync(path.join(evidenceDir,'baijiahao-cover-upload-intent.json'))),inlineIntent=JSON.parse(fs.readFileSync(path.join(evidenceDir,'baijiahao-inline-upload-intent.json'))),article={title:job.payload.article_title,content:job.payload.content_markdown,imagePaths:[cover.path,inlineIntent.path]},inline=require('./selfmedia/zhihu-publisher').importedInlineFile(job,article),expected={userId:job.payload.platform_user_id,nickname:job.payload.nickname||job.payload.account_name,avatar:job.payload.publish_account_avatar||job.payload.avatar_url};
        if(!inline||crypto.createHash('sha256').update(fs.readFileSync(cover.path)).digest('hex')!==cover.source_sha256)throw Error('百家号冻结图片变化');
        const assertIdentity=()=>native.readBaijiahaoVerifiedIdentityCheckpoint(page,{...job,baijiahaoLiveAfterCoverResume:true},expected,{evidenceDir}),identity=await assertIdentity();
        return await native.completeBaijiahaoSavedDraftAfterCover(page,article,{job:{...job,baijiahaoLiveAfterCoverResume:true},evidenceDir,review:this.config.baijiahaoNativeReview,identity,assertIdentity},inline,cover.path,cover.source_sha256);
      }finally{page.close();}
    }
    const saved=job?.payload?.baijiahao_saved_draft_resume;
    if(!saved||job?.payload?.platform!=='baijiahao'||!Number.isSafeInteger(Number(job.lease_job_id))||Number(job.lease_job_id)<=Number(saved.previous_job_id)
      ||!Number.isSafeInteger(Number(job.record_id))||job.record_id!==saved.task_id||job.payload.source_article_id!==saved.source_article_id
      ||job.payload.publish_account_id!==saved.account_id)throw new Error('百家号封面后同作业续接绑定不符');
    return this.publishToPlatform({...job,baijiahaoAfterCoverResume:true});
  }

  async completePreparedToutiaoImage({page,task,account,source,bodyImage,draftURL,beforeNativeWrite,evidenceDir}={}) {
    if(typeof beforeNativeWrite!=='function'||!page||!path.isAbsolute(evidenceDir||'')
      ||task?.module_key!=='publish.self_tasks'||task.payload?.platform!=='toutiao'
      ||source?.module_key!=='writing.articles'||source.id!==task.payload.source_article_id
      ||source.user_id!==task.user_id||account?.id!==task.payload.publish_account_id||account.user_id!==task.user_id
      ||account.payload?.platform!=='toutiao'||task.payload.source_content_sha256!==source.payload?.content_sha256
      ||!path.isAbsolute(bodyImage?.path||'')||!bodyImage.sha256||!/^https:\/\/mp\.toutiao\.com\/profile_v4\/graphic\/publish\?pgc_id=\d+$/.test(draftURL||''))throw Error('头条原稿缺图续接绑定不完整');
    const hash=crypto.createHash('sha256').update(source.payload.content_markdown).digest('hex');
    if(hash!==source.payload.content_sha256||!source.payload.image_assets?.some(a=>a.role==='inline'&&a.sha256===bodyImage.sha256)
      ||crypto.createHash('sha256').update(fs.readFileSync(bodyImage.path)).digest('hex')!==bodyImage.sha256)throw Error('头条原稿或原图已变化');
    const layoutInput={title:source.title,bodyHTML:toutiaoMarkdownToRichTextHTML(source.payload.content_markdown,source.title)};
    const layout=await captureToutiaoLayout(page,layoutInput,'editor');
    const current=await page.evaluateFunction(()=>({url:location.href,images:document.querySelectorAll('.ProseMirror[contenteditable=true] img').length}));
    if(!layout.ok||current.url!==draftURL||current.images!==0)throw Error('头条原稿缺图状态已变化');
    await assertPublisherIdentity(page,'toutiao',account.payload);await beforeNativeWrite();
    const upload=await uploadArticleImages(page,[bodyImage.path],'toutiao',{evidenceDir});
    if(upload?.ok===false)throw Error('头条原图上传结果待核对，不重复上传');
    const finalLayout=await captureToutiaoLayout(page,layoutInput,'editor');
    const readback=await page.evaluateFunction(()=>({url:location.href,title:document.querySelector('textarea[placeholder*="请输入文章标题"]')?.value,
      images:[...document.querySelectorAll('.ProseMirror .pgc-img img')].map(i=>({src:i.src,complete:i.complete,width:i.naturalWidth,height:i.naturalHeight}))}));
    if(!finalLayout.ok||readback.images.length!==1||readback.images.some(i=>!i.complete||!i.width||!i.height))throw Error('头条原图加载尚未确认，保留原稿');
    return {task_id:task.id,source_article_id:source.id,layout:finalLayout,layoutInput,readback};
  }

  async resumePreparedToutiaoArticle({page,task,account,source,prepared,cover,retainedCoverProof,beforeSubmit,evidenceDir}={}) {
    if(typeof beforeSubmit!=='function'||!page||!path.isAbsolute(evidenceDir||'')
      ||task?.module_key!=='publish.self_tasks'||task.payload?.platform!=='toutiao'
      ||source?.module_key!=='writing.articles'||source.id!==task.payload.source_article_id
      ||source.user_id!==task.user_id||account?.id!==task.payload.publish_account_id
      ||account.user_id!==task.user_id||account.payload?.platform!=='toutiao'
      ||prepared?.task_id!==task.id||prepared.source_article_id!==source.id
      ||prepared.layout?.ok!==true||prepared.layoutInput?.title!==task.title
      ||task.title!==source.title||task.payload.source_content_sha256!==source.payload?.content_sha256
      ||!path.isAbsolute(cover?.path||'')||!cover?.sha256)throw new Error('头条原生草稿续接绑定不完整');
    const markdown=source.payload.content_markdown,hash=crypto.createHash('sha256').update(markdown).digest('hex');
    const bodyHTML=toutiaoMarkdownToRichTextHTML(markdown,source.title);
    if(source.payload.content_sha256!==hash||prepared.layoutInput.bodyHTML!==bodyHTML
      ||crypto.createHash('sha256').update(fs.readFileSync(cover.path)).digest('hex')!==cover.sha256)throw new Error('头条原稿或封面已变化');
    const observed=await page.evaluateFunction(()=>({url:location.href,title:document.querySelector('textarea[placeholder*="请输入文章标题"]')?.value,
      images:[...document.querySelectorAll('.ProseMirror .pgc-img img')].map(i=>({src:i.src,complete:i.complete,width:i.naturalWidth,height:i.naturalHeight}))}));
    if(observed.url!==prepared.readback?.url||observed.title!==source.title||observed.images.length!==1
      ||observed.images.some((image,index)=>!image.complete||image.width!==prepared.readback.images[index]?.width
        ||image.height!==prepared.readback.images[index]?.height||image.src!==prepared.readback.images[index]?.src))throw new Error('头条已保存草稿或正文图片已变化');
    await assertPublisherIdentity(page,'toutiao',account.payload);
    let used=false;
    return submitToutiao(page,source.title,evidenceDir,{layoutInput:{title:source.title,bodyHTML},coverImagePath:cover.path,retainedCoverProof,
      expectedImages:{imageRequired:true,coverRequired:true,bodyImageRequired:true,expectedBodyImageCount:1},diagnosticScreenshots:false,
      beforeSubmit:async()=>{if(used)throw new Error('头条续接提交门禁已使用');used=true;await assertPublisherIdentity(page,'toutiao',account.payload);await beforeSubmit();}});
  }

  async publishToPlatform(job) {
    const observer = createPublicationObserver(this.config.trace, job);
    return observer.run('publication.native', async () => {
      let result;
      try {result=await this.publishObservedPlatform({...job, publicationObserver: observer});}
      catch(error){
        if(error.code!=='toutiao_explicit_short_title_required')throw error;
        result=safePublicationResult({success:false,status:'failed',message:error.message,failure_code:error.code,
          submit_count:0,submission_uncertain:false,no_resubmit:true,requires_user_action:false});
      }
      observer.event('publication.native_receipt', result);
      return result;
    });
  }

  async rehearsePlatformDraft(job, {onReady} = {}) {
    const {armPublicationRehearsal,continuePublicationRehearsalStage}=require('./selfmedia/publication-rehearsal');
    const gate=armPublicationRehearsal(job,onReady);
    const prepareReview=async stage=>continuePublicationRehearsalStage(gate.job,stage);
    const service=new PublishService({...this.config,weiboNativeReview:prepareReview,baijiahaoNativeReview:prepareReview});
    let native,error;
    try {native=await service.publishToPlatform(gate.job);} catch(cause) {error=cause;}
    if(gate.state.ready)return {success:true,status:'rehearsal_ready',dry_run:true,ready_at:gate.state.readyAt,submit_count:0,formal_job_created:false,runtime:gate.state.runtime};
    return {success:false,status:'rehearsal_blocked',dry_run:true,submit_count:0,formal_job_created:false,
      message:error?.message||native?.message||'发布准备未完成',code:error?.code,native,runtime:gate.state.runtime};
  }

  async publishObservedPlatform(job) {
    job = {...job, signal:job.signal || this.config?.signal};
    if (normalizeSelfMediaPlatform(job.payload?.platform || job.platform) === 'weibo') {
      job.weiboNativeReview = this.config?.weiboNativeReview;
    }
    if (normalizeSelfMediaPlatform(job.payload?.platform || job.platform) === 'baijiahao' && job.payload?.baijiahao_submit_after_review===true) {
      job.baijiahaoNativeReview = this.config?.baijiahaoNativeReview;
    }
    if (job.signal?.aborted) throw job.signal.reason || new Error("任务已取消");
    const beforeSubmit = job.beforeSubmit;
    job.beforeSubmit = async () => {
      if (job.signal?.aborted) throw job.signal.reason || new Error('任务已取消');
      if (require('./selfmedia/publication-rehearsal').isPublicationRehearsal(job)) {
        await beforeSubmit();
        throw new Error('rehearsal_final_submission_forbidden');
      }
      job.submit_intent_requested=true;
      await job.publicationObserver.run('publication.submit_intent', async () => beforeSubmit?.());
      job.submit_intent_started = true;
    };
    const payload = job.payload || {};
    if(payload.publication_manual_action?.status==='required')return safePublicationResult({success:false,status:'needs_user_action',
      publication_status:'needs_user_action',requires_user_action:true,submit_count:0,submission_uncertain:false,no_resubmit:true,
      failure_code:'account_manual_action_required',message:'账号待人工处理：'+String(payload.publication_manual_action.message||'请先按平台要求完成本人操作')});
    const moduleKey = String(job.module_key || job.moduleKey || "");
    const isSelfTask = moduleKey === "publish.self_tasks";
    const platform = String(payload.platform || job.platform || "").trim();
    rejectRemovedPlatform(platform, moduleKey, job.action);
    if (!platform) {
      throw new Error(isSelfTask
        ? "发布任务缺少 platform：请通过 record_id 回源读取任务记录后再发布"
        : "缺少发布平台");
    }
    const customAdapter = resolveAdapter(platform, {
      adapterPath: payload.adapter_path || payload.adapterPath,
      adapterDirs: payload.adapter_dirs
    });
    if (customAdapter) {
      return await runCustomAdapterPublish(customAdapter, job, { dryRun: isDryRunPayload(payload) });
    }
    if (normalizeContentType(payload) === 'video') return publishVideo(job);
    resolveCsdnUpdateTarget(payload, normalizeSelfMediaPlatform(platform));
    if (normalizeSelfMediaPlatform(platform)==='douyin') return {success:false,status:'needs_user_action',message:'抖音当前仅支持账号管理，正式投稿尚未验收'};


    if (isSelfMediaPlatform(platform)) {
      if (isDryRunPayload(payload)) {
        const preview = await previewSelfMediaArticle(job);
        return { ...preview, dry_run: true, publishedAt: "" };
      }
      const priorIntent=submissionAlreadyStarted({status:payload.publication_status,payload},{platform,accountId:payload.publish_account_id});
      let nativeResult;
      try{nativeResult=normalizeSelfMediaPlatform(platform)==='bilibili'&&typeof this.config.bilibiliNativePublisher==='function'
        ?await this.config.bilibiliNativePublisher(job):normalizeSelfMediaPlatform(platform)==='weibo'&&this.config.weiboPreparedHandoff?await this.publishWeiboPreparedRehearsal(job,this.config.weiboPreparedHandoff):this.config.preparedArticleHandoff?await this.publishPreparedArticle(job,this.config.preparedArticleHandoff):normalizeSelfMediaPlatform(platform)==='baijiahao'&&this.config.baijiahaoPreparedHandoff
        ?await this.publishBaijiahaoPreparedRehearsal(job,this.config.baijiahaoPreparedHandoff):await publishSelfMediaArticle(job);}catch(error){
        nativeResult=normalizeLocalPreparationError(error,priorIntent||job.submit_intent_requested===true||job.submit_intent_started===true);
        if(!nativeResult)throw error;
      }
      const result = normalizePreparationFailure(nativeResult,priorIntent||job.submit_intent_requested===true||job.submit_intent_started===true);
      const outcome=protectNativeOutcome(result,priorIntent||job.submit_intent_requested===true||job.submit_intent_started===true);
      const status=outcome.status;
      return safePublicationResult({ ...outcome, status,
        ...(status === 'submitted' ? {message:payload.publish_mode === 'update' ? result.message || '已提交，公开状态待核验' : '已提交，公开状态待核验'} : {}),
        ...(job.cleanup_warning ? {cleanup_warning:job.cleanup_warning} : {}), publishedAt: status === "published" ? result.publishedAt : "" });
    }

    const unsupportedInfo = describePublicationStatus('unsupported');
    return {
      success: false,
      platform,
      status: 'unsupported',
      status_label_zh: unsupportedInfo.label,
      publishURL: "",
      publishedAt: "",
      error: `暂未接入平台 "${platform}"：可运行 aimegeo-publisher init-adapter ${platform} --url <编辑页URL> 快速生成并沉淀适配器`
    };
  }

  async preparePlatformLogin(job) {
    const payload = job.payload || {};
    const moduleKey = String(job.module_key || job.moduleKey || "");
    const isSelfTask = moduleKey === "publish.self_tasks";
    const platform = String(payload.platform || job.platform || "").trim();
    rejectRemovedPlatform(platform, moduleKey, job.action);
    if (!platform) {
      throw new Error(isSelfTask
        ? "发布任务缺少 platform：请通过 record_id 回源读取任务记录后再登录"
        : "缺少发布平台");
    }

    const customAdapter = resolveAdapter(platform, {
      adapterPath: payload.adapter_path || payload.adapterPath,
      adapterDirs: payload.adapter_dirs
    });
    if (customAdapter) {
      const control = await getEnvironmentControl(payload);
      const entryUrl = payload.entry_url || customAdapter.entryUrl;
      const opened = await openPage(control.http, entryUrl);
      return {
        success: true,
        status: "prepared",
        platform: customAdapter.name,
        adapter_id: customAdapter.id,
        adapter_file: customAdapter.filePath,
        url: entryUrl,
        targetId: opened.id,
        checked_at: new Date().toISOString()
      };
    }

    if (isSelfMediaPlatform(platform)) {
      return prepareSelfMediaPlatform(job);
    }

    return {
      success: false,
      platform,
      status: "unsupported",
      error: `暂不支持平台登录准备: ${platform}`
    };
  }

  async previewPlatformDraft(job) {
    const payload = job.payload || {};
    const platform = String(payload.platform || job.platform || "");
    rejectRemovedPlatform(platform, job.module_key, job.action);
    const customAdapter = resolveAdapter(platform, {
      adapterPath: payload.adapter_path || payload.adapterPath,
      adapterDirs: payload.adapter_dirs
    });
    if (customAdapter) {
      return await runCustomAdapterPublish(customAdapter, job, { dryRun: true });
    }
    if (normalizeContentType(payload) === 'video') return publishVideo({ ...job, payload: { ...payload, dry_run: true } });
    resolveCsdnUpdateTarget(payload, normalizeSelfMediaPlatform(platform));
    if (isSelfMediaPlatform(platform)) {
      const result = await previewSelfMediaArticle(job);
      return { ...result, ...(job.cleanup_warning ? { cleanup_warning: job.cleanup_warning } : {}) };
    }
    return {
      success: false,
      platform,
      status: "unsupported",
      error: `暂不支持平台预填测试: ${platform}`
    };
  }
}

async function runCustomAdapterPublish(adapter, job, { dryRun = false } = {}) {
  const payload = job.payload || {};
  const control = await getEnvironmentControl(payload);
  if (!control.http) throw new Error("没有拿到浏览器调试地址，无法执行自定义适配器发布");
  const entryUrl = String(payload.entry_url || adapter.entryUrl || "").trim();
  const evidenceDir = ensureEvidenceDir(adapter.id, job.id || Date.now());
  const target = await openPage(control.http, entryUrl);
  let page;
  let intentMarked = false;
  const markSubmitIntent = async () => {
    intentMarked = true;
    job.submit_intent_requested = true;
    job.submit_intent_started = true;
    if (typeof job.beforeSubmit === "function") {
      await job.beforeSubmit();
    }
  };
  const saveLesson = (lesson, meta = {}) => {
    try {
      return recordLesson(adapter.id, { lesson, ...meta });
    } catch {
      return null;
    }
  };

  try {
    page = await connectTargetPage(control.http, target, 10000);
    page.abortSignal = job.signal;
    const content = firstNonEmpty(payload.content_markdown, payload.content, "");
    const title = firstNonEmpty(payload.article_title, payload.title, "未命名文章");
    const images = collectSelfMediaImageSources(payload);
    const ctx = {
      page,
      control,
      target,
      job,
      payload,
      dryRun: Boolean(dryRun),
      deliveryGoal: String(payload.delivery_goal || "publish").trim(),
      evidenceDir,
      adapter: {
        id: adapter.id,
        name: adapter.name,
        version: adapter.version,
        entryUrl,
        filePath: adapter.filePath
      },
      article: {
        title,
        content,
        summary: String(payload.summary || "").trim(),
        tags: Array.isArray(payload.tags) ? payload.tags : [],
        cover: String(payload.cover_image || "").trim(),
        images,
        videoPath: String(payload.video_path || payload.videoPath || "").trim(),
        contentType: normalizeContentType(payload)
      },
      utils: {
        sleep,
        clickVisibleText,
        evaluateFunctionWithTimeout,
        captureEvidenceScreenshot,
        markdownToParagraphs,
        escapeHTML,
        firstNonEmpty
      },
      markSubmitIntent,
      saveLesson
    };

    const rawResult = await adapter.module.publish(ctx);
    const baseResult = rawResult && typeof rawResult === "object"
      ? rawResult
      : { success: Boolean(rawResult), status: rawResult ? "submitted" : "failed" };

    if (dryRun) {
      const status = baseResult.status || (baseResult.success === false ? "failed" : "draft_ready");
      return {
        ...baseResult,
        dry_run: true,
        status,
        status_label_zh: describePublicationStatus(status, baseResult).label,
        platform: baseResult.platform || adapter.name,
        adapter_id: adapter.id,
        adapter_file: adapter.filePath,
        entry_url: entryUrl,
        evidenceDir: baseResult.evidenceDir || evidenceDir,
        publishedAt: ""
      };
    }

    const priorIntent = submissionAlreadyStarted({ status: payload.publication_status, payload }, {
      platform: adapter.id,
      accountId: payload.publish_account_id
    });
    const outcome = protectNativeOutcome(baseResult, priorIntent || intentMarked || job.submit_intent_started === true);
    const status = outcome.status;
    return {
      ...safePublicationResult({
        ...outcome,
        status,
        platform: outcome.platform || adapter.name,
        evidenceDir: outcome.evidenceDir || evidenceDir,
        publishedAt: status === "published" ? outcome.publishedAt : ""
      }),
      status_label_zh: describePublicationStatus(status, outcome).label,
      adapter_id: adapter.id,
      adapter_file: adapter.filePath,
      entry_url: entryUrl
    };
  } catch (error) {
    if (page && evidenceDir) {
      await captureEvidenceScreenshot(page, evidenceDir, "adapter-failure.png").catch(() => {});
    }
    if (intentMarked || job.submit_intent_started === true) {
      const status = "submission_unknown";
      return {
        success: false,
        status,
        status_label_zh: describePublicationStatus(status).label,
        submission_uncertain: true,
        no_resubmit: true,
        platform: adapter.name,
        adapter_id: adapter.id,
        adapter_file: adapter.filePath,
        entry_url: entryUrl,
        evidenceDir,
        message: `${adapter.name} 已发起提交但后续异常（${error.message}），已锁定防重投`
      };
    }
    error.evidenceDir = error.evidenceDir || evidenceDir;
    error.adapterFile = error.adapterFile || adapter.filePath;
    throw error;
  } finally {
    await cleanupPublishingControl(page, control, job);
  }
}

async function inspectTargetPage(options = {}) {
  const url = String(options.url || "").trim();
  if (!/^https?:\/\/\S+$/i.test(url)) {
    throw new Error("inspect-page 需要提供合法的 --url https://...");
  }
  const control = await getEnvironmentControl(options);
  if (!control.http) throw new Error("没有拿到浏览器调试地址，无法探查页面");
  const evidenceDir = ensureEvidenceDir("inspect-page", Date.now());
  const target = await openPage(control.http, url);
  let page;
  try {
    page = await connectTargetPage(control.http, target, 12000);
    await sleep(Math.max(500, Math.min(15000, Number(options.waitMs || 2500))));
    const snapshot = await page.evaluateFunction(() => {
      const isVisible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      };
      const buildSelector = (el) => {
        if (!el) return "";
        if (el.id) return `#${el.id}`;
        const parts = [el.tagName.toLowerCase()];
        const name = el.getAttribute("name");
        const placeholder = el.getAttribute("placeholder");
        if (name) parts.push(`[name="${name}"]`);
        if (placeholder) parts.push(`[placeholder="${placeholder.slice(0, 30)}"]`);
        if (!name && !placeholder && typeof el.className === "string" && el.className.trim()) {
          const classes = el.className.trim().split(/\s+/).slice(0, 2).join(".");
          if (classes) parts.push(`.${classes}`);
        }
        return parts.join("");
      };
      const inputs = [...document.querySelectorAll("input, textarea")].filter(isVisible).slice(0, 25).map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute("type") || "",
        name: el.getAttribute("name") || "",
        placeholder: el.getAttribute("placeholder") || "",
        selector: buildSelector(el)
      }));
      const editors = [...document.querySelectorAll('[contenteditable="true"], .ProseMirror, .CodeMirror, .cm-editor, textarea, iframe')]
        .filter(isVisible)
        .slice(0, 15)
        .map((el) => ({
          tag: el.tagName.toLowerCase(),
          className: typeof el.className === "string" ? el.className.slice(0, 80) : "",
          contenteditable: el.getAttribute("contenteditable") || "",
          selector: buildSelector(el)
        }));
      const fileInputs = [...document.querySelectorAll('input[type="file"]')].slice(0, 10).map((el) => ({
        accept: el.getAttribute("accept") || "",
        multiple: el.hasAttribute("multiple"),
        selector: buildSelector(el)
      }));
      const actionButtons = [...document.querySelectorAll("button, [role='button'], a")]
        .filter(isVisible)
        .map((el) => ({ text: String(el.innerText || el.textContent || "").trim().replace(/\s+/g, " "), selector: buildSelector(el) }))
        .filter((item) => item.text && item.text.length <= 24 && /发布|发表|投稿|提交|保存|草稿|publish|post|submit|draft/i.test(item.text))
        .slice(0, 20);
      return {
        url: location.href,
        title: document.title,
        is_login_page: /login|signin|passport|auth/i.test(location.href),
        inputs,
        editors,
        file_inputs: fileInputs,
        action_buttons: actionButtons
      };
    });
    const screenshotPath = path.join(evidenceDir, "inspect-page.png");
    await page.screenshot(screenshotPath).catch(() => {});
    return {
      ok: true,
      ...snapshot,
      evidence_dir: evidenceDir,
      screenshot: fs.existsSync(screenshotPath) ? screenshotPath : ""
    };
  } finally {
    await cleanupPublishingControl(page, control, {});
  }
}

module.exports = {
  PublishService,
  inspectTargetPage,
  __test: {
    verifiedXhsNativeImagePaths,
    restoreCsdnImportedTitle,
    normalizePlatformTitle,
    setToutiaoOriginalTitle,
    switchToLongArticleEditor,
    clickVisibleText,
    fillXiaohongshuEditor,
    buildToutiaoExpectedImageState,
    describeToutiaoMissingType,
    evaluateToutiaoPostcheckResult,
    reconnectOwnedTargetReadOnly,
    toutiaoMarkdownToRichTextHTML,
    buildToutiaoMarkdownFormatExpectation,
    submitToutiao,
    queryToutiaoStatus,
    waitForXiaohongshuPublishedURL,
    evaluateFunctionWithTimeout,
    pendingSubmissionReceipt,
    confirmImageUploadDialog,
    closeBlockingUploadDialog,
    confirmToutiaoPublish,
    validateToutiaoImageAssets,
    saveBaijiahaoDraft,
    markdownToParagraphs,
    assertPublisherIdentity,
    assertCsdnNativeEditorIdentity,
    validateCsdnUpdateRequest,
    buildCsdnEditURL,
    compareCsdnPublicReadback,
    isCsdnEditorTarget,
    assertCsdnUpdateAccount,
    csdnMarkdownToPlainText,
    csdnMarkdownBodyText,
    completeCsdnUpdateSubmission,
    publishSelfMediaArticle,
    submitCsdn,
    clickCsdnNativePublish,
    locateCsdnPublishConfirm,
    fillCsdnEditor,
    fillToutiaoEditor,
    importCsdnMarkdownOnce,
    captureCsdnMarkdownState,
    buildCsdnBodyImageExpectation,
    prepareCsdnPublishModal,
    ensureCsdnCreationStatement,
    ensureCsdnPublishModalCover,
    confirmCsdnCoverCrop,
    cleanupPublishingControl,
    waitForImageUploadDialog,
    shouldSkipToutiaoUploadConfirmation,
    uploadToutiaoBodyImagesOnce, readToutiaoNativeUploadState, safeToutiaoUploadError, selectPublicationTaskTab,
    enterToutiaoNativePreview
  }
};

function isSelfMediaPlatform(platform) {
  return Boolean(SELF_MEDIA_TARGETS[normalizeSelfMediaPlatform(platform)]);
}

async function publishVideo(job) {
  const platform = normalizeSelfMediaPlatform(job.payload.platform || job.platform);
  const evidenceDir = ensureEvidenceDir(`${platform}-video`, job.id || Date.now());
  const result = await runVideoPublish(job, platform, { evidenceDir, getEnvironmentControl, openPage, connectTargetPage,
    assertIdentity: assertPublisherIdentity, closeSession: easyWebBridge.closeSession, closeTarget });
  return safePublicationResult({ ...result, ...(job.cleanup_warning ? { cleanup_warning: job.cleanup_warning } : {}) });
}

async function cleanupPublishingControl(page, control, job, closeSession = easyWebBridge.closeSession) {
  const warnings = [];
  const preserveBorrowedPage = job?.borrowedNativeTaskPage === true;
  const preserveUploadPage = job?.preserveTaskPageOnUploadFailure === true
    || job?.executionState?.preserveTaskPageOnUploadFailure === true;
  const preservePublicationPage = job?.preserveTaskPageOnPublicationFailure === true
    || job?.executionState?.preserveTaskPageOnPublicationFailure === true;
  const rehearsal=require('./selfmedia/publication-rehearsal').isPublicationRehearsal(job);
  const preserveTaskPage = rehearsal || preserveUploadPage || preservePublicationPage || preserveBorrowedPage;
  if (!preserveTaskPage || rehearsal) {
    try { await page?.close(); } catch (error) { warnings.push(`页面控制清理失败：${error.message}`); }
  }
  if ((!preserveTaskPage || preserveBorrowedPage) && easyWebBridge.isControlUri(control?.http)) {
    try { await closeSession(control.http); } catch (error) { warnings.push(`本轮页面清理未完成：${error.message}`); }
  }
  if (preserveUploadPage) {
    job.upload_page_preserved_for_reconciliation = true;
    if (job.executionState && typeof job.executionState === "object") job.executionState.uploadPagePreservedForReconciliation = true;
  }
  if (preservePublicationPage) {
    job.publication_page_preserved_for_reconciliation = true;
    if (job.executionState && typeof job.executionState === "object") job.executionState.publicationPagePreservedForReconciliation = true;
  }
  if (warnings.length) job.cleanup_warning = [job.cleanup_warning, ...warnings].filter(Boolean).join('；');
}

async function prepareSelfMediaPlatform(job) {
  const payload = job.payload || {};
  const platform = normalizeSelfMediaPlatform(payload.platform || job.platform);
  const target = SELF_MEDIA_TARGETS[platform];
  if (!target) throw new Error(`暂不支持平台登录准备: ${payload.platform || job.platform || ""}`);
  const control = await getEnvironmentControl(payload);
  const opened = await openPage(control.http, target.url);
  return {
    success: true,
    status: "prepared",
    platform: target.label,
    url: target.url,
    targetId: opened.id,
    checked_at: new Date().toISOString()
  };
}

function verifiedXhsNativeImagePaths(originalPaths, assets) {
  if(assets===undefined)return originalPaths;
  if(!Array.isArray(assets)||!assets.length)throw Error('小红书原图转换绑定缺失');
  const files=sourceImageFiles(assets.map(asset=>asset.path));
  if(files.some((file,index)=>['sha256','width','height'].some(key=>file[key]!==assets[index][key])))throw Error('小红书原图转换文件已变化');
  return files.map(file=>file.path);
}

async function publishSelfMediaArticle(job) {
  const observer = job.publicationObserver || createPublicationObserver(null, job);
  const payload = job.payload || {};
  const moduleKey = String(job.module_key || job.moduleKey || "");
  const platform = normalizeSelfMediaPlatform(payload.platform || job.platform);
  const targetInfo = SELF_MEDIA_TARGETS[platform];
  if (!targetInfo) throw new Error(`暂不支持自媒体平台发布: ${payload.platform || job.platform || ""}`);
  const csdnUpdate = resolveCsdnUpdateTarget(payload, platform);
  const control = await observer.run('publication.browser_environment', () => getEnvironmentControl(payload));
  if (!control.http) throw new Error("没有拿到环境调试地址，无法执行发布");
  let page,evidenceDir,baijiahaoPhase,releaseRehearsalRendering;
  try {
  // A production contract hashes the saved UTF-8 source, including its final
  // newline. Keep those bytes before the native Markdown display normalization.
  const seriesContent = /^[a-f0-9]{64}$/.test(payload.source_content_sha256 || '') || payload.imported_article || (platform === 'csdn' && ['geo100-v1', 'official-logo-v1', 'article-media-v1'].includes(payload.production_contract?.version))
    ? [payload.content_markdown, payload.content].find(value => typeof value === 'string' && value.trim()) : undefined;
  const content = seriesContent ?? firstNonEmpty(payload.content_markdown, payload.content, "");
  const title = normalizePlatformTitle(firstNonEmpty(payload.article_title, payload.title, "未命名文章"), platform);
  const imageURLs = collectSelfMediaImageSources(payload);
  if (!content.trim()) throw new Error("文章内容为空，无法发布");

  if (platform === "github") {
    const evidenceDir = ensureEvidenceDir("github", job.id || Date.now());
    return await publishGithubGist(job, payload, control, evidenceDir);
  }

  evidenceDir = ensureEvidenceDir(platform, job.id || Date.now());
  const imageMaterializationPayload = platform === "toutiao" || platform === "xiaohongshu"
    ? { ...payload, auto_generate_images: false }
    : payload;
  const imageAssets = await observer.run('publication.resolve_images', () =>
    ensureArticleImageAssets(control.http, evidenceDir, title, imageURLs, imageMaterializationPayload), {count: imageURLs.length});
  const imagePaths = imageAssets.map((item) => item.path).filter(Boolean);

  const nativeBaijiahao=platform==='baijiahao'&&payload.baijiahao_submit_after_review===true;
  const baijiahaoIdentityExpected={userId:payload.platform_user_id,nickname:payload.nickname||payload.account_name,avatar:payload.publish_account_avatar||payload.avatar_url};
  const identityURL = nativeBaijiahao ? BAIJIAHAO_ACCOUNT_URL : platform === "zhihu" && /^[a-zA-Z0-9_-]+$/.test(payload.platform_user_id || "")
    ? `https://www.zhihu.com/people/${payload.platform_user_id}` : targetInfo.url;
  const targetURL = csdnUpdate
    ? buildCsdnEditURL(csdnUpdate.articleId)
    : platform === 'weibo' && /^[1-9]\d*$/.test(String(payload.weibo_native_draft_id || ''))
      ? `${targetInfo.url}/${payload.weibo_native_draft_id}`
      : platform === "csdn" ? `${targetInfo.url}?aigeo=${Date.now()}` : identityURL;
  const xhsResume = platform === 'xiaohongshu' && payload.xhs_long_resume
    ? await prepareXhsLongResumeTarget(control.http, typeof payload.xhs_long_resume === 'string' ? payload.xhs_long_resume : payload.xhs_long_resume.proofPath,
      {sourceArticleId:Number(payload.source_article_id),taskRecordId:Number(payload.source_record_id || payload.record_id || job.record_id),
        accountId:Number(payload.publish_account_id),title,content,jobId:Number(job.lease_job_id)||Number(String(job.id).match(/^geo-publication-job-(\d+)/)?.[1]),
        zeroFinalInputSHA:payload.zero_final_input_sha256,platformUserId:String(payload.platform_user_id||''),
        nativeTitle:(payload.xhs_native_text||payload.native_text)?.title,
        nativeSummary:(payload.xhs_native_text||payload.native_text)?.summary}) : null;
  if(xhsResume)job.preserveTaskPageOnPublicationFailure=true;
  let baijiahaoTarget;
  if(nativeBaijiahao&&payload.baijiahao_restored_source){
    const saved=payload.baijiahao_restored_source;
    if(saved.current_job_id!==job.lease_job_id||saved.task_id!==job.record_id||saved.source_article_id!==payload.source_article_id
      ||saved.account_id!==payload.publish_account_id||saved.body_sha256!==payload.source_content_sha256
      ||payload.submission_retry_review?.authorization_id!==payload.manual_retry_authorization_id
      ||!Number.isSafeInteger(saved.tab_id)||!Number.isSafeInteger(saved.group_id))throw Error('百家号人工核查原页正式租约绑定变化');
    if(saved.draft_id!=null&&!/^\d+$/.test(saved.draft_id))throw Error('百家号人工核查原稿ID不符');
    const restoredURL='https://baijiahao.baidu.com/builder/rc/edit?type=news'+(saved.draft_id?'&article_id='+saved.draft_id:'');
    baijiahaoTarget=(await getPages(control.http)).find(t=>Number(t.id)===saved.tab_id&&t.groupId===saved.group_id&&t.url===restoredURL);
    if(baijiahaoTarget)job.borrowedNativeTaskPage=true;
  }else if(nativeBaijiahao&&payload.baijiahao_saved_draft_resume){
    const saved=payload.baijiahao_saved_draft_resume;
    const lease=Number(job.lease_job_id);
    if(!isBaijiahaoSavedDraftRuntimeBinding(saved)||!Number.isSafeInteger(lease)||lease<=0||lease===saved.previous_job_id
      ||saved.task_id!==job.record_id||saved.source_article_id!==payload.source_article_id||saved.account_id!==payload.publish_account_id
      ||saved.body_sha256!==payload.source_content_sha256)throw new Error('百家号已存原稿目标绑定变化');
    const url='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+saved.draft_id;
    baijiahaoTarget=(await getPages(control.http)).find(t=>Number(t.id)===saved.tab_id&&t.url===url&&t.groupId===saved.group_id);
    if(!baijiahaoTarget)throw new Error('百家号用户原草稿页不存在，未新建');
    // Zero-submit recovery pages were created by this client's own failed job,
    // so the bridge adopts them; a user-authored draft page stays borrowed.
    if(saved.authorization==='zero_submit_'+saved.previous_job_id+'_same_saved_draft'){const bridgeControl=easyWebBridge.resolveControlHandle(control.http);bridgeControl.ownedTabIds.add(saved.tab_id);bridgeControl.ownedGroupIds.add(saved.group_id);}
    else job.borrowedNativeTaskPage=true;
  }else if(nativeBaijiahao&&payload.baijiahao_live_prewrite_resume){
    const saved=payload.baijiahao_live_prewrite_resume;
    baijiahaoTarget=(await getPages(control.http)).find(t=>Number(t.id)===saved.tab_id);
    requireBaijiahaoLivePrewriteResume(job,baijiahaoTarget);
    const bridgeControl=easyWebBridge.resolveControlHandle(control.http);
    if(bridgeControl.session&&bridgeControl.session!==saved.session)throw Error('百家号同作业恢复会话变化');
    bridgeControl.session=saved.session;bridgeControl.ownedTabIds.add(saved.tab_id);bridgeControl.ownedGroupIds.add(saved.group_id);
  }else if(nativeBaijiahao&&payload.baijiahao_empty_navigation_resume){
    const saved=payload.baijiahao_empty_navigation_resume;
    baijiahaoTarget=(await getPages(control.http)).find(t=>Number(t.id)===saved.tab_id);
    requireBaijiahaoEmptyNavigationResume(job,baijiahaoTarget);
    const bridgeControl=easyWebBridge.resolveControlHandle(control.http);
    if(bridgeControl.session&&bridgeControl.session!==saved.session)throw new Error('百家号原空稿恢复会话变化');
    // The recovery guard binds the exact tab created by its failed job.
    // Adopt only that tab, never the account's other editors or group members.
    bridgeControl.session=saved.session;
    bridgeControl.ownedTabIds.add(saved.tab_id);
    bridgeControl.ownedGroupIds.add(saved.group_id);
  }else if(nativeBaijiahao&&payload.baijiahao_native_target){
    const saved=payload.baijiahao_native_target;
    if(Number(saved.lease_job_id)!==Number(job.lease_job_id)||!saved.session||!Number.isSafeInteger(Number(saved.tab_id))||saved.url!==targetInfo.url)throw new Error('百家号本任务原生页绑定变化');
    const bridgeControl=easyWebBridge.resolveControlHandle(control.http);
    if(bridgeControl.session&&bridgeControl.session!==saved.session)throw new Error('百家号任务浏览器会话不匹配');
    bridgeControl.session=saved.session;
    baijiahaoTarget=(await getPages(control.http)).find(t=>Number(t.id)===Number(saved.tab_id)&&t.ownedByTask&&t.url===saved.url);
    if(!baijiahaoTarget)throw new Error('百家号正式绑定的本任务空稿页不存在');
  }
  let weiboRecoveryTarget;
  if(platform==='weibo'&&payload.weibo_body_prepared_resume){
    const saved=assertWeiboPreparedBodyTarget(job);
    weiboRecoveryTarget=(await getPages(control.http)).find(t=>Number(t.id)===saved.tab_id);
    if(!weiboRecoveryTarget)throw new Error('微博本任务完整原稿页不存在，未新建');
    assertWeiboPreparedBodyTarget(job,weiboRecoveryTarget);
    const bridgeControl=easyWebBridge.resolveControlHandle(control.http);
    if(bridgeControl.session&&bridgeControl.session!==saved.session)throw new Error('微博完整原稿恢复会话变化');
    bridgeControl.session=saved.session;bridgeControl.ownedTabIds.add(saved.tab_id);bridgeControl.ownedGroupIds.add(saved.group_id);
  }else if(platform==='weibo'&&payload.weibo_native_resume&&(payload.weibo_native_resume.tab_id!=null||payload.weibo_native_resume.group_id!=null||payload.weibo_native_resume.session!=null)){
    // A page-bound native resume adopts only the exact tab its failed job created.
    const saved=assertWeiboNativeResumeTarget(job);
    weiboRecoveryTarget=(await getPages(control.http)).find(t=>Number(t.id)===saved.tab_id);
    if(!weiboRecoveryTarget)throw new Error('微博本任务原稿页不存在，未新建');
    assertWeiboNativeResumeTarget(job,weiboRecoveryTarget);
    const bridgeControl=easyWebBridge.resolveControlHandle(control.http);
    if(bridgeControl.session&&bridgeControl.session!==saved.session)throw new Error('微博原稿恢复会话变化');
    bridgeControl.session=saved.session;bridgeControl.ownedTabIds.add(saved.tab_id);bridgeControl.ownedGroupIds.add(saved.group_id);
  }
  let zhihuRecoveryTarget;
  if(platform==='zhihu'&&payload.zhihu_native_target){
    const saved=payload.zhihu_native_target,resume=payload.zhihu_resume_draft;
    if(!(assertZhihuPreparedResume(job,resume)||assertZhihuBodyImageResume(job,resume))||saved.task_id!==Number(job.record_id)||saved.source_article_id!==Number(payload.source_article_id)||saved.publish_account_id!==Number(payload.publish_account_id)||saved.platform_user_id!==payload.platform_user_id||saved.body_sha256!==payload.source_content_sha256||saved.assets_sha256!==payload.source_assets_sha256||saved.draft_id!==resume.draft_id||!Number.isSafeInteger(saved.tab_id)||!Number.isSafeInteger(saved.group_id)||!saved.session)throw new Error('知乎完整原稿任务页绑定变化');
    zhihuRecoveryTarget=(await getPages(control.http)).find(t=>Number(t.id)===saved.tab_id&&Number(t.groupId)===saved.group_id&&t.url===`https://zhuanlan.zhihu.com/p/${saved.draft_id}/edit`);
    if(!zhihuRecoveryTarget)throw new Error('知乎完整原稿任务页不存在，未新建');
    const bridgeControl=easyWebBridge.resolveControlHandle(control.http);
    if(bridgeControl.session&&bridgeControl.session!==saved.session)throw new Error('知乎完整原稿会话变化');
    bridgeControl.session=saved.session;bridgeControl.ownedTabIds.add(saved.tab_id);bridgeControl.ownedGroupIds.add(saved.group_id);
    job.preserveTaskPageOnPublicationFailure=true;
  }
  if(nativeBaijiahao){
    baijiahaoPhase='target_open';
    job.preserveTaskPageOnPublicationFailure=true;
    if(job.executionState)job.executionState.preserveTaskPageOnPublicationFailure=true;
  }
  const target = baijiahaoTarget || weiboRecoveryTarget || zhihuRecoveryTarget || xhsResume?.target || await openPage(control.http, targetURL);
  if(nativeBaijiahao)baijiahaoPhase='target_connect';
  page = await connectTargetPage(control.http, target, 10000);
  page.abortSignal = job.signal;

    await sleep(4000);
    let initialBaijiahaoIdentity;
    if(nativeBaijiahao){
      baijiahaoPhase='account_read';
      initialBaijiahaoIdentity=await observer.run('publication.account_check',()=>payload.baijiahao_live_prewrite_resume?.identity_sha256?readBaijiahaoVerifiedIdentityCheckpoint(page,job,baijiahaoIdentityExpected,{evidenceDir}):baijiahaoTarget?assertNativeIdentity():assertBaijiahaoNativeIdentity(page,baijiahaoIdentityExpected));
    } else if(platform==='zhihu'&&zhihuRecoveryTarget){
      await observer.run('publication.account_check',()=>assertNativeIdentity());
    } else if (csdnUpdate) {
      await assertCsdnUpdateAccount(page, payload, csdnUpdate);
      await assertCsdnEditorTarget(page, csdnUpdate.articleId);
    } else if (platform !== 'cnblogs') {
      await observer.run('publication.account_check', () => assertPublisherIdentity(page, platform, payload));
    }
    if(isPublicationRehearsal(job)) {
      const marker=String(job.id),handle=easyWebBridge.resolveControlHandle(control.http);
      await page.evaluateFunction(marker=>document.documentElement.setAttribute('data-aigeo-article-rehearsal',marker),marker);
      const runtime={marker,source_article_id:payload.source_article_id,task_id:job.record_id,account_id:payload.publish_account_id,
        browser_id:handle.browserId,session:handle.session,tab_id:page.tabId,group_id:target.groupId,evidence_dir:evidenceDir,final_calls:0};
      recordPublicationRehearsalRuntime(job,runtime);
      fs.writeFileSync(path.join(evidenceDir,'rehearsal-runtime.json'),JSON.stringify(runtime,null,2),{mode:0o600});
      releaseRehearsalRendering=await beginBackgroundRendering(page);
    }
    const nativeArticlePlatform = nativeBaijiahao || platform === 'zhihu' || platform === 'juejin' || platform === 'cnblogs' || platform === 'weibo';
    async function assertNativeIdentity() {
      if(nativeBaijiahao&&payload.baijiahao_live_prewrite_resume?.identity_sha256)return readBaijiahaoVerifiedIdentityCheckpoint(page,job,baijiahaoIdentityExpected,{evidenceDir});
      if (platform === 'cnblogs' || platform === 'weibo') return assertPublisherIdentity(page, platform, payload);
      const identityTarget = await openPage(control.http, identityURL);
      let identityPage,verifiedBaijiahaoIdentity;
      try {
        identityPage = await connectTargetPage(control.http, identityTarget, 10000);
        await sleep(1500);
        if(nativeBaijiahao){verifiedBaijiahaoIdentity=await assertBaijiahaoNativeIdentity(identityPage,baijiahaoIdentityExpected);fs.writeFileSync(path.join(evidenceDir,'baijiahao-identity-verified.json'),JSON.stringify({at:new Date().toISOString(),tab_id:Number(identityTarget.id),identity:verifiedBaijiahaoIdentity}),{mode:0o600});return verifiedBaijiahaoIdentity;}
        return await assertPublisherIdentity(identityPage, platform, payload);
      } finally {
        await identityPage?.close();
        if(nativeBaijiahao){const owner=easyWebBridge.resolveControlHandle(control.http);await closeBaijiahaoIdentityPage({close:()=>closeTarget(control.http,identityTarget.id),readTabs:()=>getPages(control.http),identity:verifiedBaijiahaoIdentity,owned:owner.ownedTabIds.has(Number(identityTarget.id)),targetId:identityTarget.id,evidenceDir});}
        else await closeTarget(control.http, identityTarget.id);
      }
    }
    const originalBeforeSubmit = job.beforeSubmit;
    job.beforeSubmit = async () => {
      if (csdnUpdate) {
        await assertCsdnUpdateAccount(page, payload, csdnUpdate);
        await assertCsdnEditorTarget(page, csdnUpdate.articleId);
      } else if (!nativeArticlePlatform) {
        await assertPublisherIdentity(page, platform, payload);
      }
      await originalBeforeSubmit?.();
    };
    if (nativeArticlePlatform) {
      const publish = nativeBaijiahao ? publishBaijiahaoNativeArticle : platform === 'weibo' ? publishWeiboArticle : platform === 'zhihu' ? publishZhihuArticle : platform === 'juejin' ? publishJuejinArticle : publishCnblogsArticle;
      if(nativeBaijiahao)baijiahaoPhase='native_editor';
      // 微博标准 HTTP 入口不要求外部传 JS 回调，未提供时使用客户端内置 DOM 核验。
      const defaultWeiboReview = async (ready) => ({
        approved: Boolean(ready?.full_body_matched && ready?.cover?.loaded && ready?.public_full_body),
        mode: 'client_builtin_dom_review',
      });
      return await observer.run('publication.editor_and_submit', () =>
        publish(page, {title,content,imagePaths,summary:String(payload.summary || '')},
          {job,evidenceDir,assertIdentity:assertNativeIdentity,...(platform === 'weibo' ? {review:job.weiboNativeReview || payload.weibo_native_review || defaultWeiboReview} : {}),
            ...(nativeBaijiahao?{review:job.baijiahaoNativeReview,identity:initialBaijiahaoIdentity,saveDraft:saveBaijiahaoDraft}:{})}));
    }
    if (platform === "toutiao" || platform === "bilibili") {
      const hostHint = platform === "toutiao" ? "mp.toutiao.com" : "member.bilibili.com";
      const pages = await getPages(control.http);
      const liveTarget = pages.find((item) => String(item.id) === String(target.id)) || target;
      if (liveTarget.id !== target.id || page.closed) {
        try { page.close(); } catch {}
        page = await connectTargetPage(control.http, liveTarget, 15000);
        page.abortSignal = job.signal;
      }
    }
    if (platform === "bilibili") {
      const taskId = job.id || "?";
      const biliLog = (msg) => console.log(`[bilibili-flow][task:${taskId}] ${msg}`);

      // Phase 1: Fill editor content + upload body images (cover handled separately)
      biliLog("entered_publish_settings");
      page = await reconnectTargetPage(control.http, page, "member.bilibili.com", target);
      await page.screenshot(path.join(evidenceDir, "bilibili-editor-entered.png"));
      page = await reconnectTargetPage(control.http, page, "member.bilibili.com", target);
      const bilibiliUpload = await fillBilibiliEditor(page, title, content, imagePaths, { skipCover: true });
      if (imagePaths.length && !bilibiliUpload?.ok) return {
        success:false,status:'needs_user_action',platform:'B站',evidenceDir,
        message:`B站原生正文图片上传未通过（${bilibiliUpload?.detail || bilibiliUpload?.message || '未知原因'}），已停止投稿`,submit_count:0
      };

      // Phase 2: Explicit cover state machine
      let coverState = { ok: true, status: "cover_skipped_no_asset" };
      // 新版专栏编辑器的封面就是正文首图，没有独立封面上传控件；
      // 老版 state machine 在这里必然报 native_upload_required，直接跳过。
      const bilibiliNewEditor = await isBilibiliNewEditor(page).catch(() => false);
      if (bilibiliNewEditor) {
        coverState = { ok: true, status: "cover_skipped_new_editor_first_image", message: "新版专栏以正文首图为封面" };
        biliLog("cover_skipped_new_editor_first_image");
      } else if (imagePaths.length > 0 && imagePaths[0]) {
        page = await reconnectTargetPage(control.http, page, "member.bilibili.com", target);
        const toggleResult = await ensureCustomCoverEnabledIfNeeded(page, { taskId, title });
        if (toggleResult.ok) {
          await page.screenshot(path.join(evidenceDir, "bilibili-cover-enabled.png"));
          coverState = await applyCoverAndVerify(page, imagePaths[0], {
            taskId,
            title,
            httpBase: control.http,
            fallbackTarget: target
          });
          if (coverState.ok) {
            await page.screenshot(path.join(evidenceDir, "bilibili-cover-applied.png"));
            biliLog("cover_verified=true");
          } else {
            biliLog(`cover_verified=false status=${coverState.status}`);
            await page.screenshot(path.join(evidenceDir, "bilibili-cover-failed.png"));
            return {
              success: false,
              status: "cover_failed",
              platform: "B站",
              publishURL: "",
              publishUrl: "",
              evidenceDir,
              publishedAt: new Date().toISOString(),
              product: { title },
              message: `B站封面设置失败: ${coverState.message} (${coverState.status})`,
              upload: { ...bilibiliUpload, coverState }
            };
          }
        } else {
          biliLog(`custom_cover_switch_enabled=failed status=${toggleResult.status}`);
          await page.screenshot(path.join(evidenceDir, "bilibili-cover-toggle-failed.png"));
          return {
            success: false,
            status: "cover_toggle_failed",
            platform: "B站",
            publishURL: "",
            publishUrl: "",
            evidenceDir,
            publishedAt: new Date().toISOString(),
            product: { title },
            message: `B站自定义封面开关开启失败: ${toggleResult.message} (${toggleResult.status})`,
            upload: { ...bilibiliUpload, coverState: toggleResult }
          };
        }
      } else {
        biliLog("cover_skipped_no_asset");
      }

      // Phase 3: Publish
      page = await reconnectTargetPage(control.http, page, "member.bilibili.com", target);
      await page.screenshot(path.join(evidenceDir, "bilibili-ready.png"));
      if (isDryRunPayload(payload)) {
        return {
          success: true,
          dry_run: true,
          status: "dry_run_ready",
          platform: "B站",
          publishURL: "",
          publishUrl: "",
          evidenceDir,
          publishedAt: "",
          product: { title },
          message: "B站正文和封面已填充并完成截图，未点击最终发布按钮",
          upload: { ...bilibiliUpload, coverState }
        };
      }
      biliLog("publish_submitted");
      const coverInfo = coverState?.coverInfo || coverState?.cover || bilibiliUpload?.coverInfo || bilibiliUpload?.cover || null;
      await job.beforeSubmit?.();
      const publishResult = await submitBilibili(page, title, evidenceDir, coverInfo, job.beforeSubmit);
      const messages = [publishResult.message];
      if (coverState?.status !== "cover_skipped_no_asset") messages.push(`封面: ${coverState.message || coverState.status}`);
      messages.push(summarizeImageUpload(bilibiliUpload));

      return {
        success: publishResult.success,
        status: publishResult.success ? "published" : "draft_only",
        platform: "B站",
        publishURL: publishResult.publishURL,
        publishUrl: publishResult.publishURL,
        evidenceDir,
        publishedAt: new Date().toISOString(),
        product: { title },
        message: messages.filter(Boolean).join("；"),
        upload: { ...bilibiliUpload, coverState }
      };
    }

    if (platform === "baijiahao") {
      const baijiaUpload = await fillBaijiahaoEditor(page, title, content, imagePaths);
      await page.screenshot(path.join(evidenceDir, "baijiahao-ready.png"));
      const publishResult = await saveBaijiahaoDraft(page, title, markdownToParagraphs(content).join('\n'), baijiaUpload);
      return {
        ...publishResult,
        success: publishResult.success,
        status: publishResult.status,
        platform: "百家号",
        publishURL: publishResult.publishURL,
        publishUrl: publishResult.publishURL,
        evidenceDir,
        publishedAt: "",
        product: { title },
        message: [publishResult.message, summarizeImageUpload(baijiaUpload)].filter(Boolean).join("；"),
        imagePaths
      };
    }

    if (platform === "csdn") {
      if(typeof page.bridgeCommand==='function')page.evaluateFunction=(fn,...args)=>page.bridgeCommand('evaluate',{world:'MAIN',code:`(${fn.toString()})(...${JSON.stringify(args)})`});
      // Preserve the owned editor while it contains unsubmitted changes. Closing
      // it on a field/transport failure triggers CSDN's leave-page prompt.
      job.preserveTaskPageOnPublicationFailure = true;
      if (job.executionState && typeof job.executionState === "object") job.executionState.preserveTaskPageOnPublicationFailure = true;
      const bodyImageExpectation = buildCsdnBodyImageExpectation(payload, content);
      const csdnUpload = await observer.run('publication.editor_images_check', () => fillCsdnEditor(page, title, content, imagePaths, {
        allowNewPageFallback: !csdnUpdate, bodyImageExpectation, bodyImageEventsPath:path.join(evidenceDir,'csdn-body-image-events.jsonl')
      }));
      if(payload.publication_diagnostic_screenshots===true)await page.screenshot(path.join(evidenceDir, "csdn-ready.png"));
      if (!csdnUpload?.ok || csdnUpload?.formatOk === false) {
        return {
          success: false,
          status: "draft_only",
          platform: "CSDN",
          publishURL: "",
          publishUrl: "",
          evidenceDir,
          publishedAt: "",
          product: { title },
          message: csdnUpload?.message || "CSDN Markdown 格式未验收通过，已停止发布",
          ...(csdnUpload?.markdownState?.body_image_evidence ? {body_image_evidence: csdnUpload.markdownState.body_image_evidence} : {}),
          imagePaths,
          upload: csdnUpload
        };
      }
      if (isDryRunPayload(payload)) {
        return {
          success: true,
          dry_run: true,
          status: "dry_run_ready",
          platform: "CSDN",
          publishURL: "",
          publishUrl: "",
          evidenceDir,
          publishedAt: "",
          product: { title },
          message: "CSDN 标题和 Markdown 正文已填充并完成截图，未点击最终发布按钮",
          ...(csdnUpload?.markdownState?.body_image_evidence ? {body_image_evidence: csdnUpload.markdownState.body_image_evidence} : {}),
          imagePaths,
          upload: csdnUpload
        };
      }
      const publishResult = await observer.run('publication.submit_and_receipt', () => submitCsdn(
        page,
        title,
        evidenceDir,
        imagePaths[0] || "",
        control.http,
        target,
        firstNonEmpty(payload.username, payload.platform_user_key, payload.account_name),
        payload.selected_tags || payload.tags || [],
        job.beforeSubmit,
        Boolean(payload.workflow_cover_asset || ['official-logo-v1', 'article-media-v1'].includes(payload.production_contract?.version) && imagePaths[0]),
        bodyImageExpectation ? {content: csdnUpload.renderedMarkdown, expectation: csdnUpload.bodyImageExpectation} : null,
        {aiStatement: payload.ai_statement, summary: payload.summary,observer,
          diagnosticScreenshots:payload.publication_diagnostic_screenshots===true}
      ));
      if (publishResult.success === true) {
        job.preserveTaskPageOnPublicationFailure = false;
        if (job.executionState && typeof job.executionState === "object") job.executionState.preserveTaskPageOnPublicationFailure = false;
      }
      if (csdnUpdate) {
        return await completeCsdnUpdateSubmission(publishResult, csdnUpdate, {
          readback: () => readbackCsdnUpdatedArticle(control.http, csdnUpdate, title, content, evidenceDir),
          evidenceDir,
          title,
          imagePaths
        });
      }
      return {
        success: publishResult.success,
        status: publishResult.status || (publishResult.success ? "published" : "draft_only"),
        ...(publishResult.status === 'submission_unknown' ? {
          submit_count: publishResult.submit_count, submission_uncertain: true,
          no_resubmit: true, requires_user_action: false
        } : {}),
        ...(publishResult.failure_code === 'native_daily_publish_limit' ? {
          submit_count: publishResult.submit_count, submission_uncertain: false, accepted: false,
          no_resubmit: true, requires_user_action: false, failure_kind: publishResult.failure_kind,
          failure_code: publishResult.failure_code, native_rejection: publishResult.native_rejection,
          retry_after: publishResult.retry_after
        } : {}),
        platform: "CSDN",
        platform_article_id: String(publishResult.articleId || ''),
        native_cover_verified: publishResult.native_cover_verified === true,
        native_cover_verification: publishResult.native_cover_verification,
        native_tags_verified: publishResult.native_tags_verified === true,
        native_tags_verification: publishResult.native_tags_verification,
        ...(publishResult.body_image_evidence ? {body_image_evidence: publishResult.body_image_evidence} : {}),
        publishURL: publishResult.publishURL,
        publishUrl: publishResult.publishURL,
        evidenceDir,
        publishedAt: new Date().toISOString(),
        product: { title },
        message: publishResult.message,
        imagePaths
      };
    }

    if (platform === "qiehao") {
      const qiehaoUpload = await fillQiehaoEditor(page, title, content, imagePaths);
      if (imagePaths.length && !qiehaoUpload?.ok) return {
        success:false,status:'needs_user_action',platform:'企鹅号',evidenceDir,
        message:'企鹅号原生图片上传未通过，已停止投稿',submit_count:0
      };
      await page.screenshot(path.join(evidenceDir, "qiehao-ready.png"));
      await job.beforeSubmit?.();
      const publishResult = await submitQiehao(page, title, evidenceDir, job.beforeSubmit);
      return {
        success: publishResult.success,
        status: publishResult.success ? "published" : "draft_only",
        platform: "企鹅号",
        publishURL: publishResult.publishURL,
        publishUrl: publishResult.publishURL,
        evidenceDir,
        publishedAt: new Date().toISOString(),
        product: { title },
        message: [publishResult.message, summarizeImageUpload(qiehaoUpload)].filter(Boolean).join("；"),
        imagePaths
      };
    }

    if (platform === "xiaohongshu") {
      const publishFlag = payload.publish;
      const action = String(job.action || payload.action || "").trim().toLowerCase();
      const isPublishTask = moduleKey === "publish.self_tasks"
        || action === "publish"
        || publishFlag === true
        || publishFlag === "true"
        || publishFlag === 1
        || publishFlag === "1";
      const hasImages = Array.isArray(imagePaths) && imagePaths.length > 0;
      const nativeCapabilities = await readXhsEditorMode(page);
      const route = selectXhsPublicationRoute({title, content, hasImages, capabilities: nativeCapabilities,
        stagedLongArticle: payload.xhs_stage_only === true || Boolean(payload.xhs_long_resume)});
      fs.writeFileSync(path.join(evidenceDir, 'xhs-route.json'), JSON.stringify({route, nativeCapabilities,
        source_title: title, source_body_sha256: crypto.createHash('sha256').update(content).digest('hex')}, null, 2));
      const isImageTextTask = isPublishTask && hasImages && route.mode === 'image_text';

      if (isImageTextTask) {
        console.log(`[xiaohongshu][task:${job.id || "?"}] image_text_primary_path, publishFlag=${JSON.stringify(publishFlag)}, images=${imagePaths.length}`);
        const imageTextResult = await runXiaohongshuImagePublishFlow(page, {
          title,
          content,
          images: imagePaths
        }, {
          publish: true,
          beforeSubmit: job.beforeSubmit,
          signal: job.signal,
          publishTimeoutMs: 30000,
          evidenceDir
        });
        if (imageTextResult.success) {
          const profile = await readXiaohongshuProfile(page).catch(() => ({}));
          return {
            success: true,
            status: "submitted",
            platform: "小红书",
            publishURL: imageTextResult.publish_result?.publishURL || "",
            publishUrl: imageTextResult.publish_result?.publishURL || "",
            evidenceDir,
            publishedAt: new Date().toISOString(),
            product: { title },
            message: imageTextResult.message || "小红书图文笔记已发布",
            account_name: profile.nickname || profile.username || "",
            platform_user_key: profile.userId || "",
            final_click_evidence: imageTextResult.publish_result?.final_click_evidence
          };
        }
        return {
          success: false,
          status: imageTextResult.publish_result?.receipt_pending ? 'submission_unknown'
            : imageTextResult.publish_result?.attempted ? 'needs_user_action' : 'failed',
          submission_uncertain: Boolean(imageTextResult.publish_result?.submission_uncertain || imageTextResult.publish_result?.attempted),
          no_resubmit: Boolean(imageTextResult.publish_result?.no_resubmit || imageTextResult.publish_result?.attempted),
          ...(imageTextResult.publish_result?.receipt_pending ? {receipt_pending: true} : {}),
          final_click_evidence: imageTextResult.publish_result?.final_click_evidence,
          platform: '小红书',
          message: imageTextResult.message || '图文流程未通过，保留原稿等待核验',
          evidenceDir
        };
      }


      // A timed-out read can follow successful native pagination. Preserve the
      // exact draft for reconciliation instead of deleting its only runtime.
      job.preserveTaskPageOnPublicationFailure=true;
      const xhsTitle = [...String(title || '').replace(/[\r\n]+/g, ' ').trim()].slice(0, 20).join('');
      const xhsSummary = String(payload.summary || '').trim().slice(0, 1000);
      const defaultXhsNativeText = { mode: 'standard_article', title: xhsTitle, summary: xhsSummary };
      const defaultXhsCoverImage = imagePaths[0] ? { mode: 'standard_article', path: imagePaths[0] } : undefined;
      const longResult = await runXhsLongArticlePublishFlow(page, {title,content,summary:String(payload.summary || ''),
        images:verifiedXhsNativeImagePaths(imagePaths,payload.xhs_native_body_images),sourceArticleId:Number(payload.source_article_id),importedArticle:payload.imported_article}, {
        allowSelectTaskTab:false,
        platformUserId:String(payload.platform_user_id||''),
        nativeText:payload.xhs_native_text || payload.native_text || defaultXhsNativeText,coverImage:payload.xhs_cover_image || defaultXhsCoverImage,resumeProof:xhsResume?.proof,
        publish:payload.xhs_stage_only!==true,submitWhenNativeReady:payload.xhs_stage_only!==true&&payload.xhs_submit_when_native_ready!==false,visualReview:payload.xhs_visual_review,nativeReview:payload.xhs_native_review,
        stageContext:async()=>{
          const live=(await getPages(control.http)).find(t=>Number(t.id)===page.tabId);
          if(!live||!page.control?.ownedTabIds.has(page.tabId)||!page.control.ownedGroupIds.has(Number(live.groupId)))throw new Error('小红书长文保留页面归属未确认');
          return {browserId:page.control.browserId,tabId:page.tabId,groupId:Number(live.groupId),taskRecordId:Number(payload.source_record_id||payload.record_id||job.record_id),accountId:Number(payload.publish_account_id)};
        },
        beforeSubmit:job.beforeSubmit,signal:job.signal,evidenceDir,
        ensureLongEditor:async()=>{
          const transition=await switchToLongArticleEditor(page);
          fs.writeFileSync(path.join(evidenceDir,'xhs-long-editor-transition.json'),JSON.stringify(transition,null,2),{mode:0o600});
          return transition;
        },
        uploadImage:async filename=>uploadXhsNativeImageOnce(page,filename,{evidenceDir,signal:job.signal}),
        uploadCover:async (filename,selector)=>{
          if(typeof page.bridgeCommand!=='function')throw new Error('小红书原生封面上传需要Easy WebBridge');
          return page.bridgeCommand('upload',{selector,files:[filename]},15000);
        },
        publishOnce:options=>require('./selfmedia/xiaohongshu/xiaohongshu-workflow').maybePublishXiaohongshu(page,options)
      });
      if(longResult.status==='draft_ready'){job.preserveTaskPageOnPublicationFailure=true;if(job.executionState)job.executionState.preserveTaskPageOnPublicationFailure=true;}
      if(longResult.success&&['submitted','under_review','published'].includes(longResult.status)){
        job.preserveTaskPageOnPublicationFailure=false;if(job.executionState)job.executionState.preserveTaskPageOnPublicationFailure=false;
      }
      return {...longResult,platform:'小红书',evidenceDir,product:{title},
        publishURL:longResult.publish_result?.publishURL || '',publishUrl:longResult.publish_result?.publishURL || '',
        final_click_evidence:longResult.publish_result?.final_click_evidence};
    }

  // 头条默认走 JS/CDP 模式，提高时序容差
  if (platform === "toutiao") {
    const taskId = job.id || "?";
    const toutiaoLog = createToutiaoFlowLogger(taskId);
    const toutiaoPlan = buildToutiaoImagePlan(payload, imageAssets);
    const expectedImages = buildToutiaoExpectedImageState(toutiaoPlan);
    const assetValidation = validateToutiaoImageAssets(toutiaoPlan);
    toutiaoLog("article_images_loaded", {
      requested_count: toutiaoPlan.requestedSources.length,
      resolved_count: toutiaoPlan.allPaths.length,
      cover_required: expectedImages.coverRequired,
      body_required: expectedImages.bodyImageRequired,
      body_count: toutiaoPlan.bodyPaths.length,
      missing_count: assetValidation.missingSources.length
    });
    if (!assetValidation.ok) {
      return {
        success: false,
        status: assetValidation.status,
        platform: "头条",
        publishURL: "",
        publishUrl: "",
        evidenceDir,
        publishedAt: "",
        product: { title },
        message: `头条图片资产不完整：${assetValidation.message}`,
        imagePaths: toutiaoPlan.allPaths,
        upload: {
          imagePlan: toutiaoPlan,
          assetValidation
        }
      };
    }
    const toutiaoUpload = await observer.run('publication.editor_images_check', () => fillToutiaoEditor(page, title, content, toutiaoPlan.bodyPaths, {
      taskId,
      log: toutiaoLog,
      evidenceDir,
      nativeUploadFocus: job.nativeUploadFocus
    }));
    try { page.close(); } catch {}
    {
      page = await reconnectOwnedTargetReadOnly(control.http, target);
      page.abortSignal = job.signal;
    }
    await job.onToutiaoPageReconnected?.(page, { phase: "ready_after_body_upload" });
    if(payload.publication_diagnostic_screenshots===true)await captureEvidenceScreenshot(page, path.join(evidenceDir, "toutiao-ready.png"), {
      log: toutiaoLog,
      stage: "ready"
    });
    if (toutiaoUpload?.ok === false || toutiaoUpload?.formatOk === false) {
      return {
        success: false,
        status: toutiaoUpload?.formatOk === false ? "format_failed" : "body_images_missing",
        platform: "头条",
        publishURL: "",
        publishUrl: "",
        evidenceDir,
        publishedAt: "",
        product: { title },
        message: toutiaoUpload?.message || "头条正文或正文图片未通过校验，已停止发布",
        ...(toutiaoUpload?.detail ? {error: toutiaoUpload.detail} : {}),
        imagePaths: toutiaoPlan.bodyPaths,
        upload: toutiaoUpload
      };
    }
    const publishResult = await observer.run('publication.submit_and_receipt', () => submitToutiao(page, title, evidenceDir, {
      coverImagePath: toutiaoPlan.coverPath,
      beforeSubmit: job.beforeSubmit,
      layoutInput: toutiaoUpload.layoutInput,
      expectedImages,
      log: toutiaoLog,
      nativeUploadFocus: job.nativeUploadFocus,
      httpBase: control.http,
      target
    }));
    return {
      success: publishResult.success,
      status: publishResult.status || (publishResult.success ? "published" : "draft_only"),
      platform: "头条",
      publishURL: publishResult.publishURL,
      publishUrl: publishResult.publishURL,
      evidenceDir,
      publishedAt: new Date().toISOString(),
      product: { title },
      message: [publishResult.message, summarizeImageUpload(toutiaoUpload)].filter(Boolean).join("；"),
      imagePaths: toutiaoPlan.allPaths,
      upload: {
        ...toutiaoUpload,
        imagePlan: toutiaoPlan,
        postcheck: publishResult.postcheck
      }
    };
  }

  } catch(error) {
    if(platform==='baijiahao'&&payload.baijiahao_submit_after_review===true&&evidenceDir){
      const prewrite=!fs.existsSync(path.join(evidenceDir,'baijiahao-source-binding.json'));
      fs.writeFileSync(path.join(evidenceDir,'baijiahao-execution-failure.json'),JSON.stringify({at:new Date().toISOString(),job_id:job.lease_job_id,task_id:job.record_id,source_article_id:payload.source_article_id,account_id:payload.publish_account_id,phase:baijiahaoPhase||'resolve_images',tab_id:page?.tabId,source_binding_reached:!prewrite,prewrite_failure_verified:prewrite,final_intent_exists:fs.existsSync(path.join(evidenceDir,'baijiahao-submit-intent.json')),bridge_action:error.bridgeAction||null,cdp_method:error.cdpMethod||null,...(error.code==='baijiahao_native_content_not_ready'?{failure_code:error.code,readiness_snapshot:error.readiness_snapshot}:{}),message:error.message}),{mode:0o600});
    }
    throw error;
  } finally {
    try{await releaseRehearsalRendering?.();}catch(error){job.cleanup_warning=String(error.message||error);}
    await observer.run('publication.cleanup', () => cleanupPublishingControl(page, control, job));
  }
}

async function previewSelfMediaArticle(job) {
  const payload = job.payload || {};
  if (payload.publish_mode === "update") {
    return publishSelfMediaArticle({ ...job, payload: { ...payload, dry_run: true } });
  }
  const platform = normalizeSelfMediaPlatform(payload.platform || job.platform);
  const targetInfo = SELF_MEDIA_TARGETS[platform];
  if (!targetInfo) throw new Error(`暂不支持自媒体平台预填: ${payload.platform || job.platform || ""}`);
  const control = await getEnvironmentControl(payload);
  if (!control.http) throw new Error("没有拿到环境调试地址，无法执行预填测试");
  let page;
  try {
  const content = firstNonEmpty(payload.content_markdown, payload.content, "");
  const title = normalizePlatformTitle(firstNonEmpty(payload.article_title, payload.title, "未命名文章"), platform);
  const imageURLs = collectSelfMediaImageSources(payload);
  if (!content.trim()) throw new Error("文章内容为空，无法执行预填测试");

  const target = await openPage(control.http, targetInfo.url);
  page = await connectTargetPage(control.http, target, 10000);
  page.abortSignal = job.signal;
  const evidenceDir = ensureEvidenceDir(`${platform}-preview`, job.id || Date.now());

    const imagePaths = await ensureArticleImages(control.http, evidenceDir, title, imageURLs, payload);
    await sleep(4000);

    let uploadResult = { ok: false, message: "no_images", detail: "no image paths provided" };
    let fillResult = { ok: true };
    if (platform === "bilibili") {
      uploadResult = await fillBilibiliEditor(page, title, content, imagePaths, { skipCover: true });
      await page.screenshot(path.join(evidenceDir, "bilibili-preview-ready.png"));
    } else if (platform === "baijiahao") {
      uploadResult = await fillBaijiahaoEditor(page, title, content, imagePaths);
      await page.screenshot(path.join(evidenceDir, "baijiahao-preview-ready.png"));
    } else if (platform === "toutiao") {
      uploadResult = await fillToutiaoEditor(page, title, content, []);
      await page.screenshot(path.join(evidenceDir, "toutiao-preview-ready.png"));
    } else if (platform === "csdn") {
      uploadResult = await fillCsdnEditor(page, title, content, imagePaths);
      await page.screenshot(path.join(evidenceDir, "csdn-preview-ready.png"));
    } else if (platform === "xiaohongshu") {
      const imageTextResult = await runXiaohongshuImagePublishFlow(page, {
        title,
        content,
        images: imagePaths
      }, {
        publish: false,
        evidenceDir
      });
      uploadResult = {
        ok: Boolean(imageTextResult.success),
        workflow: imageTextResult
      };
      fillResult = imageTextResult;
      await page.screenshot(path.join(evidenceDir, "xiaohongshu-preview-ready.png"), { timeoutMs: 60000 }).catch((err) => {
        console.error("[preview] 小红书截图失败:", err.message);
      });
    }

    const editorState = await captureEditorState(page, platform).catch(() => ({}));

    // Determine real status based on what actually succeeded
    let status = "editor_opened";
    const hasTitle = editorState.title && String(editorState.title).trim().length > 0;
    const hasContent = editorState.content_length > 0;
    const hasImage = uploadResult?.ok === true;

    if (hasTitle && hasContent && hasImage) {
      status = "draft_ready";
    } else if (hasTitle && hasContent && !hasImage) {
      status = "content_filled";
    } else if (hasTitle || hasContent) {
      status = "content_filled";
    } else {
      status = "editor_opened";
    }

    return {
      success: true,
      status,
      platform: targetInfo.label,
      title,
      evidenceDir,
      imagePaths,
      upload: uploadResult,
      fill: fillResult,
      editorState,
      checkedAt: new Date().toISOString()
    };
  } finally {
    await cleanupPublishingControl(page, control, job);
  }
}
