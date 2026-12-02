const {createHash} = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const sha = value => createHash('sha256').update(value).digest('hex')
const fail = code => {throw Object.assign(new Error(code), {code})}

function parseMarkdownImages(markdown) {
  const pattern = /!\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:[ \t]+["'][^\n]*?["'])?[ \t]*\)/g
  const images = []
  let fence = ''
  for (const line of String(markdown).split(/\r?\n/)) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/)
    if (marker) {
      if (!fence) fence = marker[1][0]
      else if (marker[1][0] === fence) fence = ''
      continue
    }
    if (fence) continue
    const remainder = line.replace(pattern, (_match, angle, plain) => {
      images.push(angle || plain)
      return ''
    })
    if (/!\[|<img\b/i.test(remainder)) fail('imported_markdown_image_syntax_unsupported')
  }
  return images
}

function decodeAlias(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || /[\\?#\u0000-\u001f\u007f]/.test(value)
    || /^[a-z][a-z\d+.-]*:/i.test(value) || path.posix.isAbsolute(value)) fail('imported_markdown_image_alias_invalid')
  let decoded
  try {decoded = decodeURIComponent(value)} catch {fail('imported_markdown_image_alias_invalid')}
  if (!decoded || /[\\?#\u0000-\u001f\u007f]/.test(decoded) || /^[a-z][a-z\d+.-]*:/i.test(decoded)
    || path.posix.isAbsolute(decoded)) fail('imported_markdown_image_alias_invalid')
  return decoded
}

function parseImageDimensions(bytes, mime) {
  if (mime === 'image/png') {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      || bytes.toString('ascii', 12, 16) !== 'IHDR') return null
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (mime === 'image/jpeg') {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue }
      const marker = bytes[offset + 1]
      const len = bytes.readUInt16BE(offset + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) }
      }
      offset += 2 + len
    }
    return {}
  }
  if (mime === 'image/webp') {
    if (bytes.length < 30 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return null
    const kind = bytes.toString('ascii', 12, 16)
    if (kind === 'VP8X') return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) }
    if (kind === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
    if (kind === 'VP8L') {
      const bits = bytes.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    return {}
  }
  return null
}

function detectMimeFromBytes(bytes) {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return ''
}

function resolveLocalAssetPath(value, { imageRoot } = {}) {
  const source = String(value || '').trim()
  if (!source) return ''
  if (source.startsWith('/assets/images/')) {
    let rootDir = imageRoot || String(process.env.AIGEO_IMAGE_ROOT || '').trim()
    if (!rootDir && typeof globalThis.__AIGEO_IMAGE_ROOT__ === 'string') {
      rootDir = globalThis.__AIGEO_IMAGE_ROOT__.trim()
    }
    if (!rootDir && typeof globalThis.__AIGEO_GET_IMAGE_ROOT__ === 'function') {
      try { rootDir = String(globalThis.__AIGEO_GET_IMAGE_ROOT__() || '').trim() } catch {}
    }
    if (!rootDir || !fs.existsSync(rootDir)) return ''
    const realRoot = fs.realpathSync(rootDir)
    const candidate = path.resolve(realRoot, decodeURIComponent(source.slice('/assets/images/'.length)))
    if (candidate.startsWith(realRoot + path.sep) && fs.existsSync(candidate)) return fs.realpathSync(candidate)
    return ''
  }
  if (path.isAbsolute(source) && fs.existsSync(source)) return fs.realpathSync(source)
  return ''
}

function decodeImageSource(value, { imageRoot } = {}) {
  const source = String(value || '').trim()
  if (/^data:image\//.test(source)) return decodeDataImage(source)
  const localPath = resolveLocalAssetPath(source, { imageRoot })
  if (!localPath) fail('imported_image_bytes_missing')
  const bytes = fs.readFileSync(localPath)
  const mime = detectMimeFromBytes(bytes)
  if (!mime) fail('imported_image_bytes_invalid')
  const dims = parseImageDimensions(bytes, mime)
  if (!dims) fail('imported_image_bytes_invalid')
  return { bytes, mime, sha256: sha(bytes), localPath, ...dims }
}
function decodeDataImage(value) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(String(value || ''))
  if (!match) fail('imported_image_bytes_missing')
  const encoded = match[2].replace(/\s/g, '')
  if (!encoded || encoded.length % 4 === 1) fail('imported_image_bytes_invalid')
  const bytes = Buffer.from(encoded, 'base64')
  if (!bytes.length || bytes.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) fail('imported_image_bytes_invalid')
  const mime = match[1]
  const valid = mime === 'image/png'
    ? bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      && bytes.toString('ascii', 12, 16) === 'IHDR'
    : mime === 'image/jpeg' ? bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  if (!valid) fail('imported_image_bytes_invalid')
  const dimensions = mime === 'image/png' ? {width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20)} : {}
  return {bytes, mime, sha256: sha(bytes), ...dimensions}
}

function packagePath(sourcePath) {
  if (typeof sourcePath !== 'string' || !sourcePath || sourcePath.length > 2048
    || path.posix.isAbsolute(sourcePath) || sourcePath.includes('\\') || /[?#\u0000-\u001f\u007f]/.test(sourcePath)) {
    fail('imported_asset_path_invalid')
  }
  const normalized = path.posix.normalize(sourcePath)
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) fail('imported_asset_path_invalid')
  return normalized
}

/**
 * Resolve imported Markdown image aliases to the exact frozen data-URI bytes
 * and asset metadata. The returned rows are unique by content_images index,
 * while aliases preserve each source URL used by the unchanged Markdown.
 */
function resolveImportedArticleImageAliases(payload, markdown) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || typeof markdown !== 'string' || !/^[a-f0-9]{64}$/.test(payload.content_sha256 || '')
    || sha(markdown) !== payload.content_sha256) fail('imported_article_body_binding_changed')
  if (payload.content_markdown !== undefined && payload.content_markdown !== markdown
    || payload.imported_article?.schema_version !== 1
    || payload.imported_article.source_markdown_sha256 !== payload.content_sha256) fail('imported_article_body_binding_changed')

  const parsed = parseMarkdownImages(markdown)
  const refs = payload.article_image_references
  if (!parsed.length) {
    if (Array.isArray(refs) && refs.length) fail('imported_article_image_reference_unused')
    return {body_sha256: payload.content_sha256, images: [], markdown_images: [], references: []}
  }
  if (!Array.isArray(refs) || refs.length === 0) fail('imported_article_image_reference_missing')

  const sourceMarkdownPath = packagePath(payload.imported_article?.source_markdown_path)
  const imageList = payload.content_images
  const assets = payload.image_assets
  if (!Array.isArray(imageList) || !Array.isArray(assets)) fail('imported_article_image_assets_missing')

  const parsedByAlias = new Map()
  for (const source of parsed) {
    const alias = decodeAlias(source)
    const values = parsedByAlias.get(alias) || []
    if (!values.includes(source)) values.push(source)
    parsedByAlias.set(alias, values)
  }
  const refsByAlias = new Map()
  const literalSources = new Set()
  for (const ref of refs) {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref) || typeof ref.source !== 'string'
      || !Number.isSafeInteger(ref.index) || ref.index < 0 || ref.index >= imageList.length) fail('imported_article_image_reference_invalid')
    if (literalSources.has(ref.source)) fail('imported_article_image_reference_duplicate')
    literalSources.add(ref.source)
    const alias = decodeAlias(ref.source)
    if (!parsedByAlias.has(alias)) fail('imported_article_image_reference_unused')
    const old = refsByAlias.get(alias)
    if (old !== undefined && old !== ref.index) fail('imported_article_image_reference_conflict')
    refsByAlias.set(alias, ref.index)
  }
  for (const alias of parsedByAlias.keys()) if (!refsByAlias.has(alias)) fail('imported_article_image_reference_missing')

  const byIndex = new Map()
  for (const alias of parsedByAlias.keys()) {
    const index = refsByAlias.get(alias)
    const decoded = decodeDataImage(imageList[index])
    const resolvedPath = packagePath(path.posix.normalize(path.posix.join(
      path.posix.dirname(sourceMarkdownPath), alias)))
    const matches = assets.filter(asset => asset && typeof asset === 'object'
      && ['cover', 'inline'].includes(asset.role) && packagePath(asset.path) === resolvedPath
      && asset.sha256 === decoded.sha256)
    if (matches.length !== 1) fail(matches.length ? 'imported_article_image_asset_ambiguous' : 'imported_article_image_asset_mismatch')
    const asset = matches[0]
    if (![asset.width, asset.height].every(value => Number.isSafeInteger(value) && value > 0 && value <= 4096)
      || decoded.width !== undefined && (decoded.width !== asset.width || decoded.height !== asset.height)) {
      fail('imported_article_image_dimensions_mismatch')
    }
    const item = byIndex.get(index)
    if (item) {
      if (item.sha256 !== decoded.sha256 || item.asset.path !== asset.path) fail('imported_article_image_index_conflict')
      item.aliases.push(...parsedByAlias.get(alias))
    } else {
      byIndex.set(index, {index, source: parsedByAlias.get(alias)[0], aliases: [...parsedByAlias.get(alias)], sha256: decoded.sha256,
        mime: decoded.mime, width: asset.width, height: asset.height, asset, bytes: decoded.bytes})
    }
  }

  return {
    body_sha256: payload.content_sha256,
    images: [...byIndex.values()].sort((a, b) => a.index - b.index),
    markdown_images: parsed,
    references: [...parsedByAlias.entries()].flatMap(([alias, sources]) => sources.map(source => ({
      source, index: refsByAlias.get(alias), sha256: byIndex.get(refsByAlias.get(alias)).sha256
    })))
  }
}

module.exports = {resolveImportedArticleImageAliases, decodeImageSource, resolveLocalAssetPath}
