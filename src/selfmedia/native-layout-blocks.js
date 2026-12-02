'use strict';

// Self-contained so the same reader can run through Easy WebBridge evaluate.
// Only read the actual body root; titles, avatars and toolbar labels are outside it.
function snapshotNativeBlocks(root, options = {}) {
  if (!root) return { blocks: [], unsupported: ['body_root_missing'], loadedBodyImages: 0 };
  const blocks = [], unsupported = [];
  function visit(element) {
    const tag = element.tagName;
    // Toutiao's image node-view is a non-editable `__syl_tag` block around a
    // `.pgc-img-wrapper`. Its editor-only mask says “编辑 / 搜图”, while a
    // `.caption-textarea-pre` is a UI placeholder. Neither belongs to article
    // copy; loaded image evidence is still counted from the real root below.
    if (element.getAttribute('contenteditable') === 'false'
        && (element.classList?.contains('pgc-img') || element.querySelector('.pgc-img, .pgc-img-wrapper'))) return;
    if (element.matches?.('pre.caption-textarea-pre')) return;
    // The native code node contains one serialized PRE plus CodeMirror's
    // rendered lines, gutters and measurement copies. Read the code once and
    // require the visible editor to agree, rather than counting its UI as copy.
    if (element.matches?.('[code_block="true"][contenteditable="false"]')) {
      const serialized = element.querySelector('templ pre code');
      const lines = [...element.querySelectorAll('.CodeMirror-code .CodeMirror-line')];
      if (!serialized || !lines.length) {unsupported.push('native_code_mapping_missing');return;}
      const text = serialized.textContent || '';
      const sourceLines = text.replace(/\r\n?/g, '\n').split('\n');
      const rendered = lines.map((line, index) => {
        const value = line.textContent || '';
        // CodeMirror represents an empty code line with one zero-width cursor
        // placeholder. Map only that native marker and an actually empty source
        // line; zero-width characters in program text must still match exactly.
        const placeholders = line.querySelectorAll('span[cm-text=""]');
        if (sourceLines[index] === '' && value === '\u200b' && placeholders.length === 1
            && placeholders[0].childElementCount === 0 && placeholders[0].textContent === value) return '';
        return value;
      }).join('\n');
      const normalize = value => value.replace(/\r\n?/g, '\n').trimEnd();
      if (normalize(text) !== normalize(rendered)) unsupported.push('native_code_render_mismatch');
      blocks.push({type:'code', text});return;
    }
    if (['SCRIPT', 'STYLE', 'BUTTON', 'INPUT', 'TEXTAREA', 'IMG', 'VIDEO'].includes(tag)) return;
    const text = element.textContent || '';
    if (/^H[1-6]$/.test(tag)) { if (text.trim()) blocks.push({ type: 'heading', text }); return; }
    if (tag === 'PRE') { blocks.push({ type: 'code', text: element.querySelector('code')?.textContent ?? text }); return; }
    if (tag === 'BLOCKQUOTE') { if (text.trim()) blocks.push({ type: 'quote', text }); return; }
    if (tag === 'LI') {
      if (element.querySelector('li')) unsupported.push('nested_list');
      if (text.trim()) blocks.push({ type: 'list_item', text });
      return;
    }
    if (tag === 'P') { if (text.trim()) blocks.push({ type: 'paragraph', text }); return; }
    if (tag === 'TABLE') {
      if (options.tables !== true) {unsupported.push('table_requires_platform_mapping');return;}
      if (element.querySelector('table, caption')) unsupported.push('complex_table_requires_mapping');
      const rows = [...element.querySelectorAll('tr')].filter(row => row.closest('table') === element)
        .map(row => [...row.children].filter(cell => ['TD','TH'].includes(cell.tagName)).map(cell => {
          if (cell.colSpan !== 1 || cell.rowSpan !== 1) unsupported.push('merged_table_cell_requires_mapping');
          return cell.textContent || '';
        }));
      if (!rows.length || !rows[0].length || rows.some(row => row.length !== rows[0].length)) unsupported.push('table_grid_missing_or_ragged');
      blocks.push({type:'table', text:JSON.stringify(rows), rows});return;
    }
    if (tag === 'HR') return;
    for (const node of element.childNodes) {
      if (node.nodeType === 1) visit(node);
      else if (node.nodeType === 3 && node.textContent.trim()) unsupported.push('unmapped_body_text');
    }
  }
  for (const node of root.childNodes) {
    if (node.nodeType === 1) visit(node);
    else if (node.nodeType === 3 && node.textContent.trim()) unsupported.push('unmapped_body_text');
  }
  return {
    blocks, unsupported: [...new Set(unsupported)],
    loadedBodyImages: [...root.querySelectorAll('img')].filter(img => img.complete && img.naturalWidth > 0).length,
  };
}


module.exports = { snapshotNativeBlocks };
