const fs = require('fs');
const path = require('path');

function resolveLocalImageURL(source, imageRoot) {
  let url;
  try { url = new URL(source); } catch { return ''; }
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1','localhost'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || !url.pathname.startsWith('/assets/images/')) return '';
  if (!imageRoot) throw new Error('本机图片目录未配置，请在图片所属客户端执行');
  let relative;
  try { relative=decodeURIComponent(url.pathname.slice('/assets/images/'.length)); } catch { throw new Error('本机图片地址无效'); }
  const root=fs.realpathSync(imageRoot);
  const candidate=path.resolve(root,relative);
  if (!candidate.startsWith(root+path.sep) || !/\.(?:png|jpe?g|gif|webp|svg)$/i.test(candidate)) throw new Error('本机图片路径越界或格式无效');
  if (!fs.existsSync(candidate)) throw new Error('本机图片文件不存在，请确认素材所属客户端');
  const actual=fs.realpathSync(candidate);
  if (!actual.startsWith(root+path.sep) || !fs.statSync(actual).isFile()) throw new Error('本机图片实际路径越界');
  return actual;
}
module.exports={resolveLocalImageURL};
