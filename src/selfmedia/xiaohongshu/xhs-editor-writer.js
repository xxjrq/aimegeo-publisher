const {mapShellContinuation, canonicalizeShellWords} = require('../native-shell-format.cjs');

/**
 * XHS 编辑器写入层
 * Markdown -> HTML -> ProseMirror innerHTML
 * 参考头条实现：直接生成 HTML 写入编辑器
 */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function inlineMarkdownToHtml(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/__(.+?)__/g, "<strong>$1</strong>")
    .replace(/`(.+?)`/g, "<code>$1</code>");
}

function markdownToXhsHtml(markdown) {
  const source = String(markdown || "")
    .replace(/\r\n/g, "\n")
    .replace(/^---\n[\s\S]*?\n---\n+/, "")  // 去除 frontmatter
    .trim();

  const lines = source.split("\n");
  const html = [];
  let paragraph = [];
  let listItems = [];
  let inCode = false;
  let codeLines = [];
  let codeLanguage = "";

  const flushParagraph = () => {
    if (!paragraph.length) return;
    html.push(`<p>${inlineMarkdownToHtml(escapeHtml(paragraph.join(" ")))}</p>`);
    paragraph = [];
  };

  const flushList = () => {
    if (!listItems.length) return;
    html.push(`<ul>${listItems.map((item) => `<li>${inlineMarkdownToHtml(escapeHtml(item))}</li>`).join("")}</ul>`);
    listItems = [];
  };

  const flushCode = () => {
    if (!codeLines.length) return;
    const code = codeLines.join("\n");
    const mapped = /^(bash|sh|shell)$/i.test(codeLanguage) ? mapShellContinuation(code) : null;
    const singleLine = mapped === null ? null : canonicalizeShellWords(mapped);
    html.push(singleLine === null ? `<pre><code>${escapeHtml(code)}</code></pre>` : `<p><code>${escapeHtml(singleLine)}</code></p>`);
    codeLines = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();

    if (/^```/.test(line.trim())) {
      if (inCode) {
        flushCode();
        inCode = false;
      } else {
        flushParagraph();
        flushList();
        inCode = true;
        codeLanguage = line.trim().slice(3).trim();
        codeLines = [];
      }
      continue;
    }

    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }

    // Heading: # h1 -> <h1>, ## h2 -> <h2>
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flushParagraph();
      flushList();
      const level = Math.min(2, heading[1].length);  // XHS 只支持 h1/h2
      html.push(`<h${level}>${inlineMarkdownToHtml(escapeHtml(heading[2].trim()))}</h${level}>`);
      continue;
    }

    // List item
    const list = line.match(/^\s*(?:[-*+]\s+|\d+[.)]\s+)(.+)$/);
    if (list) {
      flushParagraph();
      listItems.push(list[1].trim());
      continue;
    }

    // Keep quoted words exact; empty Markdown quote lines contain no text.
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      flushParagraph();
      flushList();
      if (quote[1].trim()) html.push(`<p>${inlineMarkdownToHtml(escapeHtml(quote[1].trim()))}</p>`);
      continue;
    }

    // Normal paragraph
    flushList();
    const cleaned = line
      .replace(/!\[[^\]]*\]\([^)]+\)/g, "")  // 去除图片
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")  // 链接保留文案
      .trim();

    if (cleaned) {
      paragraph.push(cleaned);
    }
  }

  flushParagraph();
  flushList();
  if (inCode) flushCode();


  return html.join("");
}

async function writeXhsBlocksToEditor(page, blocks) {
  // blocks 参数兼容旧接口，但实际直接转 HTML
  const markdown = Array.isArray(blocks)
    ? blocks.map((b) => {
        if (b.type === "heading") return `${"#".repeat(b.level || 1)} ${b.text}`;
        if (b.type === "paragraph") return b.text;
        if (b.type === "list_item") return b.ordered ? `${b.index || 1}. ${b.text}` : `- ${b.text}`;
        if (b.type === "tag_line") return b.text;
        return "";
      }).filter(Boolean).join("\n\n")
    : String(blocks || "");

  const html = markdownToXhsHtml(markdown);

  const result = await page.evaluateFunction((inputHtml) => {
    function isVisible(el) {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    }

    function selectEditor() {
      const selectors = [
        ".tiptap.ProseMirror",
        ".ProseMirror[contenteditable='true']",
        "[contenteditable='true'][class*='ProseMirror']",
        "[contenteditable='true'][data-placeholder*='正文']",
        "[contenteditable='true'][data-placeholder*='输入正文']"
      ];
      for (const selector of selectors) {
        const nodes = Array.from(document.querySelectorAll(selector)).filter(isVisible);
        if (nodes[0]) return nodes[0];
      }
      return null;
    }

    const editor = selectEditor();
    if (!editor) return { ok: false, message: "没有找到小红书正文编辑器" };

    // Clear and set HTML directly (same as toutiao approach)
    editor.focus();
    editor.innerHTML = inputHtml;

    // Dispatch events to trigger ProseMirror update
    editor.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, inputType: "insertFromPaste", data: "" }));
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: "" }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));

    // Read back DOM structure
    const paragraphs = Array.from(editor.querySelectorAll("p, h1, h2, li")).filter((p) => {
      const rect = p.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    const innerText = editor.innerText || "";

    return {
      ok: true,
      written: inputHtml.length,
      paragraphCount: paragraphs.length,
      textLength: innerText.trim().length,
      excerpt: innerText.trim().slice(0, 300),
      htmlPreview: editor.innerHTML.slice(0, 500)
    };
  }, html);

  if (!result?.ok) return result;

  await sleep(800);

  const verify = await page.evaluateFunction(() => {
    const editor = document.querySelector(".tiptap.ProseMirror,.ProseMirror[contenteditable='true'],[contenteditable='true'][class*='ProseMirror']");
    if (!editor) return { ok: false, message: "editor_not_found" };
    const paragraphs = Array.from(editor.querySelectorAll("p, h1, h2, li")).filter((p) => p.getBoundingClientRect().width > 0);
    return {
      paragraphCount: paragraphs.length,
      textLength: (editor.innerText || "").trim().length,
      htmlExcerpt: editor.innerHTML.slice(0, 600)
    };
  });

  return {
    ...result,
    verify,
    ok: Boolean(verify.paragraphCount >= 3 && verify.textLength > 0)
  };
}

module.exports = {
  writeXhsBlocksToEditor,
  markdownToXhsHtml
};
