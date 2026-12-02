/**
 * XHS 专用内容规范化层
 * Markdown -> XhsBlock[] (轻量转换，不做截断)
 */

function markdownToXhsBlocks(markdown) {
  const text = String(markdown || "").replace(/\r\n/g, "\n").trim();
  const withoutFrontmatter = text.startsWith("---\n")
    ? text.replace(/^---\n[\s\S]*?\n---\n+/, "")
    : text;

  const lines = withoutFrontmatter.split("\n");
  const blocks = [];
  let codeLines = [];
  let inCode = false;

  const flushCode = () => {
    if (codeLines.length === 0) return;
    const codeText = codeLines.join("\n").trim();
    if (codeText) {
      blocks.push({ type: "paragraph", text: `代码说明：${codeText}` });
    }
    codeLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trimEnd();

    if (/^```/.test(line.trim())) {
      if (inCode) {
        flushCode();
        inCode = false;
      } else {
        inCode = true;
        codeLines = [];
      }
      continue;
    }

    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }

    if (!line.trim()) {
      continue;  // 跳过空行，不生成 spacer
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(2, headingMatch[1].length);
      blocks.push({ type: "heading", text: headingMatch[2].trim(), level });
      continue;
    }

    // Unordered list
    const unorderedMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    if (unorderedMatch) {
      blocks.push({ type: "list_item", text: unorderedMatch[1].trim(), ordered: false });
      continue;
    }

    // Ordered list
    const orderedMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (orderedMatch) {
      const index = Number((line.match(/^\s*(\d+)/) || ["0"])[0]);
      blocks.push({ type: "list_item", text: orderedMatch[1].trim(), ordered: true, index });
      continue;
    }

    // Blockquote
    const quoteMatch = line.match(/^\s*>\s?(.+)$/);
    if (quoteMatch) {
      blocks.push({ type: "paragraph", text: `提示：${quoteMatch[1].trim()}` });
      continue;
    }

    // Normal paragraph
    const cleaned = line
      .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .trim();

    if (cleaned) {
      blocks.push({ type: "paragraph", text: cleaned });
    }
  }

  if (inCode) flushCode();

  return blocks;
}

function truncateXhsTitle(title) {
  return String(title || "").replace(/\s+/g, " ").trim().slice(0, 20);
}

function xhsBlocksToPlainText(blocks) {
  return blocks
    .map((b) => {
      if (b.type === "heading") return b.text;
      if (b.type === "paragraph") return b.text;
      if (b.type === "list_item") return b.ordered ? `${b.index || 1}. ${b.text}` : `- ${b.text}`;
      return "";
    })
    .filter(Boolean)
    .join("\n\n");
}

module.exports = {
  markdownToXhsBlocks,
  truncateXhsTitle,
  xhsBlocksToPlainText
};
