'use strict';

const fs = require('node:fs');
const path = require('node:path');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

const ARTICLE_PLATFORMS = Object.freeze([
  'baijiahao',
  'toutiao',
  'bilibili',
  'xiaohongshu',
  'douyin',
  'csdn',
  'qiehao',
  'zhihu',
  'juejin',
  'weibo',
  'cnblogs',
  'github'
]);

const VIDEO_PLATFORMS = Object.freeze([
  'douyin',
  'bilibili',
  'xiaohongshu',
  'weibo',
  'youtube',
  'instagram',
  'facebook'
]);

const PLATFORMS = Object.freeze(Array.from(new Set([...ARTICLE_PLATFORMS, ...VIDEO_PLATFORMS])));

const srcRoot = __dirname;

function resolveModule(relPath) {
  const normalized = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..')) {
    throw new Error(`非法的发布器模块路径: ${relPath}`);
  }
  const target = path.resolve(srcRoot, normalized);
  if (target !== srcRoot && !target.startsWith(srcRoot + path.sep)) {
    throw new Error(`非法的发布器模块路径: ${relPath}`);
  }
  return require(target);
}

const publishServiceMod = require('./publish-service');
const videoPublisherMod = require('./video-publisher');
const accountSyncMod = require('./platform-account-sync');
const readbackMod = require('./publication-readback');
const environmentClient = require('./environment-client');
const easyWebBridge = require('./easy-webbridge-client');
const cdpClient = require('./cdp-client');
const publishContent = require('./publish-content');
const publicationPolicy = require('./selfmedia-publication-policy');
const adapterRegistry = require('./adapter-registry');
const learningStore = require('./learning-store');
const { createPublicationObserver } = require('./selfmedia/publication-observer');
const csdnTags = require('./selfmedia/csdn-tags');
const xhsPublicationContract = require('./selfmedia/xhs-publication-contract');
const xhsLongArticle = require('./selfmedia/xiaohongshu/xhs-long-article');
const nativeLayoutBlocks = require('./selfmedia/native-layout-blocks');

function listAllPlatforms(options = {}) {
  const discovered = adapterRegistry.discoverAdapters(options);
  const custom = discovered.adapters.map((item) => item.id);
  return {
    builtin_article: [...ARTICLE_PLATFORMS],
    builtin_video: [...VIDEO_PLATFORMS],
    custom,
    all: Array.from(new Set([...PLATFORMS, ...custom])),
    adapter_dirs: discovered.dirs,
    adapter_errors: discovered.errors
  };
}

async function invokeRuntimeAction(action, payload = {}) {
  const name = String(action || '').trim();
  switch (name) {
    case 'diagnose_environment':
      return await environmentClient.diagnoseEnvironment(payload);
    case 'list_platforms':
      return listAllPlatforms(payload);
    case 'list_adapters': {
      const discovered = adapterRegistry.discoverAdapters(payload);
      return {
        dirs: discovered.dirs,
        errors: discovered.errors,
        adapters: discovered.adapters.map((item) => ({
          id: item.id,
          name: item.name,
          version: item.version,
          contentTypes: item.contentTypes,
          entryUrl: item.entryUrl,
          aliases: item.aliases,
          notes: item.notes,
          hasInspectAccount: item.hasInspectAccount,
          filePath: item.filePath,
          source: item.source
        }))
      };
    }
    case 'init_adapter':
      return adapterRegistry.scaffoldAdapter(payload.platform, payload);
    case 'inspect_page':
      return await publishServiceMod.inspectTargetPage(payload);
    case 'list_lessons':
      return payload.platform
        ? learningStore.readPlatformLearning(payload.platform, payload)
        : learningStore.listPlatformLearnings(payload);
    case 'record_lesson':
      return learningStore.recordLesson(payload.platform, payload, payload);
    default:
      throw new Error(`不支持的运行时扩展动作: ${name || '(empty)'}`);
  }
}

async function runExtensionJob(job, _context) {
  const moduleKey = String(job?.module_key || job?.moduleKey || '').trim();
  if (moduleKey !== 'publisher.extension') {
    return null;
  }
  const action = String(job?.action || job?.type || '').trim();
  const data = await invokeRuntimeAction(action, job?.payload || {});
  return { success: true, module_key: moduleKey, action, data };
}

module.exports = {
  version: pkg.version,
  name: pkg.name,
  PLATFORMS,
  ARTICLE_PLATFORMS,
  VIDEO_PLATFORMS,
  listAllPlatforms,
  invokeRuntimeAction,
  runExtensionJob,
  PublishService: publishServiceMod.PublishService,
  inspectTargetPage: publishServiceMod.inspectTargetPage,
  publishServiceMod,
  runVideoPublish: videoPublisherMod.runVideoPublish,
  verifyVideoFile: videoPublisherMod.verifyVideoFile,
  videoPublisherMod,
  syncPlatformAccount: accountSyncMod.syncPlatformAccount,
  accountSyncMod,
  readPublication: readbackMod.readPublication,
  readbackMod,
  environmentClient,
  easyWebBridge,
  cdpClient,
  publishContent,
  publicationPolicy,
  describePublicationStatus: publicationPolicy.describePublicationStatus,
  adapterRegistry,
  learningStore,
  createPublicationObserver,
  csdnTags,
  xhsPublicationContract,
  xhsLongArticle,
  nativeLayoutBlocks,
  resolveModule
};
