/**
 * XHS 格式验收层
 * 从编辑器 DOM 读取结构，输出格式验收报告
 */

async function validateXhsEditorLayout(page, blocks) {
  const result = await page.evaluateFunction((inputBlocks) => {
    function isVisible(el) {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    }

    const editor = document.querySelector(".tiptap.ProseMirror,.ProseMirror[contenteditable='true'],[contenteditable='true'][class*='ProseMirror']");
    const titleInput = document.querySelector("input.d-text[placeholder*='标题'],input[placeholder*='填写标题'],input[placeholder*='标题'],textarea[placeholder*='标题']");

    const title = titleInput ? String(titleInput.value || titleInput.textContent || "").trim() : "";
    const titleLimit = Number(titleInput?.getAttribute('maxlength')) || 20;
    const titleLengthOk = title.length >= 1 && title.length <= titleLimit;

    const innerText = editor ? String(editor.innerText || "").trim() : "";
    const bodyLength = innerText.length;
    const counter = /(?:正文|字数)[：:]?\s*\d+\s*[/／]\s*(\d+)/.exec(document.body?.innerText || '');
    const bodyLimit = Number(editor?.getAttribute('maxlength') || editor?.getAttribute('data-maxlength') || counter?.[1]) || 1000;
    const bodyLengthOk = bodyLength >= 50 && bodyLength <= bodyLimit;

    // Count all visible text blocks (p, h1, h2, li)
    const paragraphs = editor
      ? Array.from(editor.querySelectorAll("p, h1, h2, li")).filter(isVisible)
      : [];
    const paragraphCount = paragraphs.length;

    // Detect collapsed single block
    const hasCollapsedSingleBlock = paragraphCount <= 1;

    // Heading count: check h1/h2 tags first, then fallback to p tags matching heading texts
    let headingCount = editor
      ? Array.from(editor.querySelectorAll("h1,h2,h3,h4,h5,h6")).filter(isVisible).length
      : 0;

    if (headingCount === 0 && editor) {
      const headingTexts = inputBlocks.filter((b) => b.type === "heading").map((b) => b.text);
      if (headingTexts.length > 0) {
        const allParagraphs = Array.from(editor.querySelectorAll("p")).filter(isVisible);
        headingCount = allParagraphs.filter((p) => {
          const text = String(p.textContent || "").trim();
          return headingTexts.some((ht) => text === ht || text.includes(ht));
        }).length;
      }
    }

    // List count
    const listCount = paragraphs.filter((p) => {
      const text = String(p.textContent || "").trim();
      return /^-\s/.test(text) || /^\d+\.\s/.test(text);
    }).length;

    const expectedHeadings = inputBlocks.filter((b) => b.type === "heading").length;
    const expectedLists = inputBlocks.filter((b) => b.type === "list_item").length;

    const issues = [];
    if (!titleLengthOk) issues.push(`标题长度异常: ${title.length} 字`);
    if (!bodyLengthOk) issues.push(`正文字数不在原生范围内: ${bodyLength} / ${bodyLimit} 字`);
    if (paragraphCount < 3) issues.push(`段落数不足: ${paragraphCount}`);
    if (hasCollapsedSingleBlock) issues.push("正文塌缩为单一大文本块");

    const passed =
      titleLengthOk &&
      bodyLengthOk &&
      paragraphCount >= 3 &&
      !hasCollapsedSingleBlock;

    return {
      passed,
      titleLengthOk,
      titleLimit,
      bodyLengthOk,
      bodyLimit,
      paragraphCount,
      hasCollapsedSingleBlock,
      headingCount,
      listCount,
      expectedHeadings,
      expectedLists,
      title,
      bodyLength,
      bodyPreview: innerText.slice(0, 200),
      htmlPreview: editor ? editor.innerHTML.slice(0, 600) : "",
      issues
    };
  }, blocks);

  return result || {
    passed: false,
    titleLengthOk: false,
    bodyLengthOk: false,
    paragraphCount: 0,
    hasCollapsedSingleBlock: true,
    headingCount: 0,
    listCount: 0,
    issues: ["验收脚本执行失败"]
  };
}

module.exports = {
  validateXhsEditorLayout
};
