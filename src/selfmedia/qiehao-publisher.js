'use strict';

const path = require('path');
const { sleep, markdownToParagraphs } = require('./shared/publish-utils');

async function fillQiehaoEditor(page, title, markdown, imagePaths) {
  const paragraphs = markdownToParagraphs(markdown);

  // If editor is not loaded, click "内容发布" to navigate to editor
  let hasEditor = await hasQiehaoEditor(page);
  if (!hasEditor) {
    console.log("[企鹅号] 编辑器未加载，尝试点击内容发布...");
    await page.evaluateFunction(() => {
      const targetHref = "https://om.qq.com/main/creation/article";
      const links = Array.from(document.querySelectorAll("a"));
      const pub = links.find((el) => /内容发布|发布内容/i.test(el.textContent || "") || String(el.href || "").includes("/main/creation/article"));
      if (pub) {
        pub.click();
        return;
      }
      location.href = targetHref;
    });
    await sleep(5000);
    hasEditor = await hasQiehaoEditor(page);
  }

  if (!hasEditor) {
    await page.evaluateFunction(() => {
      location.href = "https://om.qq.com/main/creation/article";
    }).catch(() => undefined);
    await sleep(6000);
    hasEditor = await hasQiehaoEditor(page);
  }

  if (!hasEditor) {
    await page.evaluateFunction(() => {
      const visible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      };
      const btn = Array.from(document.querySelectorAll("button, a, div, span"))
        .filter(visible)
        .find((el) => /开始创作|内容发布|发布内容|文章/.test((el.textContent || "").replace(/\s+/g, "")));
      if (btn) btn.click();
    }).catch(() => undefined);
    await sleep(5000);
  }

  await waitQiehaoEditorReady(page).catch(() => null);

  // Fill title
  const titleResult = await page.evaluateFunction((inputTitle) => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const findVisible = (selectors) => {
      for (const selector of selectors) {
        const items = Array.from(document.querySelectorAll(selector));
        const found = items.find(isVisible);
        if (found) return found;
      }
      return null;
    };

    const titleInput = findVisible([
      "[contenteditable='true'][class*='inputautogrowing']",
      "[contenteditable='true']",
      "input[placeholder*='标题']",
      "input[placeholder*='请输入']",
      "textarea[placeholder*='标题']",
      "[class*='title'] input",
      "[class*='Title'] input",
      "#title"
    ]);
    if (!titleInput) return { ok: false, message: "没有找到企鹅号标题输入框" };

    titleInput.focus();
    if (titleInput.getAttribute("contenteditable") === "true") {
      titleInput.innerText = inputTitle;
    } else {
      titleInput.value = inputTitle;
    }
    titleInput.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: inputTitle }));
    titleInput.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  }, title);
  if (!titleResult?.ok) throw new Error(titleResult?.message || "填写企鹅号标题失败");
  await sleep(500);

  // Fill body
  const bodyResult = await page.evaluateFunction((inputParagraphs, inputImages) => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };

    const content = inputParagraphs.join("\n\n");

    // Try contenteditable div first (exclude small title inputs)
    const editors = Array.from(document.querySelectorAll("[contenteditable='true']")).filter(isVisible);
    const editor = editors.find((el) => el.getBoundingClientRect().height > 100)
      || editors.find((el) => /ProseMirror|editor/i.test(el.className || ""))
      || editors[0];

    if (editor) {
      editor.focus();
      editor.innerText = content;
      // Insert images as paragraph placeholders (same pattern as other platforms)
      if (inputImages && inputImages.length > 0) {
        inputImages.forEach((url) => {
          const p = document.createElement("p");
          p.textContent = `配图：${url}`;
          editor.appendChild(p);
        });
      }
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: content }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, via: "contenteditable" };
    }

    // Try textarea
    const textareas = Array.from(document.querySelectorAll("textarea"))
      .filter(isVisible)
      .filter((t) => t.getBoundingClientRect().height > 100);
    const ta = textareas[0];
    if (ta) {
      ta.focus();
      ta.value = content;
      if (inputImages && inputImages.length > 0) {
        ta.value += "\n\n" + inputImages.map((url) => `配图：${url}`).join("\n");
      }
      ta.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: content }));
      ta.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, via: "textarea" };
    }

    return { ok: false, message: "没有找到企鹅号正文编辑器" };
  }, paragraphs, imagePaths);
  if (!bodyResult?.ok) throw new Error(bodyResult?.message || "填写企鹅号正文失败");

  await waitQiehaoEditorReady(page).catch(() => null);

  // Fill category (required field) — find the select element and pick first option
  const categoryResult = await page.evaluateFunction(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };

    // Prefer common category chips rendered by Qiehao near the category field.
    const commonChip = Array.from(document.querySelectorAll("span, button, div"))
      .filter(isVisible)
      .find((el) => /^(科技|互联网)$/.test((el.textContent || "").replace(/\s+/g, "")));
    if (commonChip) {
      commonChip.scrollIntoView({ block: "center" });
      commonChip.click();
      return { opened: false, selected: true, text: (commonChip.textContent || "").trim(), reason: "common_chip" };
    }

    // Find any select-like element with "请选择分类" placeholder
    const allInputs = Array.from(document.querySelectorAll("input, .el-select, [class*='select']")).filter(isVisible);
    const categorySelect = allInputs.find((el) => {
      const placeholder = el.placeholder || el.getAttribute("placeholder") || "";
      return /请选择分类|请选择/.test(placeholder);
    }) || allInputs.find((el) => {
      const text = (el.textContent || "").replace(/\s+/g, "");
      return text === "请选择分类" || text.includes("请选择分类");
    });

    if (!categorySelect) return { opened: false, reason: "no_category_field" };

    // Click to open dropdown
    categorySelect.scrollIntoView({ block: "center" });
    categorySelect.click();
    return { opened: true, reason: "clicked_category" };
  }).catch(() => ({ opened: false }));

  if (categoryResult?.selected) {
    console.log("[企鹅号] 已选择常用分类:", categoryResult.text);
  } else if (categoryResult?.opened) {
    console.log("[企鹅号] 已打开分类下拉框");
    await sleep(2000);

    // Select first visible option from the dropdown
    const categorySelected = await page.evaluateFunction(() => {
      const isVisible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      };

      // Find dropdown popup - Element Plus renders it at body level
      const dropdowns = Array.from(document.querySelectorAll(".el-select-dropdown, .el-popper, [class*='select-dropdown'], [class*='popper']")).filter(isVisible);
      for (const dropdown of dropdowns) {
        const items = Array.from(dropdown.querySelectorAll(".el-select-dropdown__item, li, [class*='item'], [class*='option']")).filter(isVisible);
        for (const item of items) {
          const text = (item.textContent || "").replace(/\s+/g, "");
          if (text && text.length > 1 && !/请选择/.test(text)) {
            item.click();
            return { selected: true, text };
          }
        }
      }

      // Fallback: any visible item that looks like a category
      const allItems = Array.from(document.querySelectorAll(".el-select-dropdown__item, li")).filter(isVisible);
      for (const item of allItems) {
        const text = (item.textContent || "").replace(/\s+/g, "");
        if (text && text.length > 1 && text.length < 30 && !/请选择|账号|设置|主页|权益/.test(text)) {
          item.click();
          return { selected: true, text };
        }
      }

      return { selected: false, reason: "no_valid_option" };
    }).catch(() => ({ selected: false }));

    if (categorySelected?.selected) {
      console.log("[企鹅号] 已选择分类:", categorySelected.text);
    } else {
      console.log("[企鹅号] 分类选择失败:", categorySelected?.reason);
    }
  } else {
    console.log("[企鹅号] 分类字段未找到:", categoryResult?.reason);
  }
  await sleep(800);

  // Fill declaration (required field) — click "添加内容自主声明", then confirm dialog
  const declOpen = await page.evaluateFunction(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    // Find element whose own text contains the target (not ancestors)
    const addBtn = Array.from(document.querySelectorAll("button, a, div, span"))
      .filter(isVisible)
      .find((el) => {
        for (const node of el.childNodes) {
          if (node.nodeType === Node.TEXT_NODE && /添加内容自主声明/.test(node.textContent || "")) return true;
        }
        return false;
      });
    if (addBtn) {
      addBtn.scrollIntoView({ block: "center" });
      addBtn.click();
      return { clicked: true };
    }
    return { clicked: false };
  }).catch(() => ({ clicked: false }));

  if (declOpen?.clicked) {
    await sleep(1500);
    // Dialog should be open now — click confirm (default "暂无声明" is already selected)
    await page.evaluateFunction(() => {
      const isVisible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      };
      // Find confirm button in the declaration dialog (must be a small element, not the whole page)
      const confirmBtn = Array.from(document.querySelectorAll("button, a, div, span"))
        .filter(isVisible)
        .filter((el) => el.getBoundingClientRect().width < 300 && el.getBoundingClientRect().height < 80)
        .find((el) => {
          for (const node of el.childNodes) {
            if (node.nodeType === Node.TEXT_NODE) {
              const text = (node.textContent || "").replace(/\s+/g, "");
              if (text === "确认" || text === "确定") return true;
            }
          }
          return false;
        });
      if (confirmBtn) {
        confirmBtn.scrollIntoView({ block: "center" });
        confirmBtn.click();
        return { confirmed: true, text: confirmBtn.textContent?.trim() };
      }
      return { confirmed: false };
    }).catch(() => ({ confirmed: false }));
    await sleep(600);
  }

  // Upload cover image if provided. Qiehao requires cover before enabling publish.
  const uploadResult = imagePaths.length > 0
    ? await uploadQiehaoCoverImage(page, imagePaths[0]).catch((error) => ({ ok: false, message: error.message }))
    : { ok: false, message: "no_images" };

  return uploadResult;
}

async function uploadQiehaoCoverImage(page, imagePath) {
  const prepared = await page.evaluateFunction(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const root = document.querySelector("#articlePublish-coverinfo") || document;
    const existing = Array.from(root.querySelectorAll("img, [style*='background-image']")).find(isVisible);
    if (existing) return { ok: true, already: true };
    const trigger = root.querySelector("button[class*='addCoverBtn']")
      || Array.from(root.querySelectorAll("button, div, span, label, i, svg"))
      .filter(isVisible)
      .find((el) => /上传|封面|\+/.test((el.textContent || el.getAttribute("class") || "").replace(/\s+/g, "")))
      || Array.from(root.querySelectorAll("button, div, span, label, i, svg")).filter(isVisible).sort((a, b) => {
        const ar = a.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        return (br.width * br.height) - (ar.width * ar.height);
      })[0];
    if (!trigger) return { ok: false, message: "no_cover_trigger" };
    trigger.scrollIntoView({ block: "center", inline: "center" });
    const rect = trigger.getBoundingClientRect();
    return { ok: true, clicked: false, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  if (!prepared?.ok) return prepared || { ok: false, message: "cover_prepare_failed" };
  if (prepared.already) return { ok: true, uploaded: 0, message: "already_has_cover" };
  if (Number.isFinite(prepared.x) && Number.isFinite(prepared.y)) {
    await page.click(prepared.x, prepared.y);
  }
  await sleep(1500);
  const localTab = await page.evaluateFunction(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const dialog = Array.from(document.querySelectorAll(".omui-dialog-wrapper.open, .omui-dialog, [class*='dialog']"))
      .find(isVisible) || document;
    const tab = Array.from(dialog.querySelectorAll("li, button, div, span, a"))
      .filter(isVisible)
      .find((el) => (el.textContent || "").replace(/\s+/g, "") === "本地上传");
    if (!tab) return { ok: false, message: "local_upload_tab_not_found" };
    const rect = tab.getBoundingClientRect();
    return { ok: true, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  if (localTab?.ok) {
    await page.click(localTab.x, localTab.y);
    await sleep(1500);
  }
  const token = `aigeo-qiehao-cover-${Date.now()}`;
  const selector = await page.evaluateFunction((inputToken) => {
    const inputs = Array.from(document.querySelectorAll("input[type=file]")).filter((input) => !input.disabled);
    const input = inputs.find((item) => /image|\*/i.test(item.accept || "")) || inputs[0];
    if (!input) return "";
    input.setAttribute("data-aigeo-upload-token", inputToken);
    return `input[type="file"][data-aigeo-upload-token="${inputToken}"]`;
  }, token);
  if (!selector) return { ok: false, message: "cover_input_not_found" };
  await page.uploadFiles([imagePath], selector);
  await sleep(6000);
  await page.evaluateFunction(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const dialog = Array.from(document.querySelectorAll(".omui-dialog-wrapper.open, .omui-dialog, [class*='dialog']"))
      .find(isVisible) || document;
    const selectable = Array.from(dialog.querySelectorAll("img, [style*='background-image'], .omui-upload-image-list li, [class*='upload-image-list'] li"))
      .filter(isVisible)
      .find((el) => el.getBoundingClientRect().width > 20 && el.getBoundingClientRect().height > 20);
    if (selectable) selectable.click();
    return Boolean(selectable);
  }).catch(() => false);
  await sleep(800);
  await page.evaluateFunction(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const dialog = Array.from(document.querySelectorAll(".omui-dialog-wrapper.open, .omui-dialog, [class*='dialog']"))
      .find(isVisible) || document;
    const btn = Array.from(dialog.querySelectorAll("button, [role='button'], div, span"))
      .filter(isVisible)
      .filter((el) => !el.disabled && el.getAttribute("aria-disabled") !== "true" && !/disabled/.test(String(el.className || "")))
      .find((el) => /^(确认|确定|完成)$/.test((el.textContent || "").replace(/\s+/g, "")));
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  }).catch(() => false);
  await sleep(2000);
  const state = await page.evaluateFunction(() => {
    const root = document.querySelector("#articlePublish-coverinfo") || document;
    const hasCover = Array.from(root.querySelectorAll("img, [style*='background-image']")).some((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 20 && rect.height > 20;
    });
    return { ok: hasCover, hasCover };
  });
  return { ...state, uploaded: state?.ok ? 1 : 0 };
}

async function hasQiehaoEditor(page) {
  return page.evaluateFunction(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const editors = Array.from(document.querySelectorAll("[contenteditable='true'], .ProseMirror, .ExEditor-basic")).filter(isVisible);
    const title = Array.from(document.querySelectorAll("[contenteditable='true'][class*='inputautogrowing'], input[placeholder*='标题'], textarea[placeholder*='标题']"))
      .find(isVisible);
    return Boolean(title && editors.some((el) => el.getBoundingClientRect().height > 80))
      || editors.some((el) => /ProseMirror|ExEditor/.test(String(el.className || "")) && el.getBoundingClientRect().height > 100);
  }).catch(() => false);
}

async function submitQiehao(page, expectedTitle, evidenceDir, beforeSubmit) {
  await waitQiehaoEditorReady(page).catch(() => null);

  // Step 1: Find and click the "发布" button
  const buttonInfo = await page.evaluateFunction(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const allEls = Array.from(document.querySelectorAll("button, [role='button'], div, span")).filter(isVisible);
    for (const el of allEls) {
      const text = (el.textContent || "").replace(/\s+/g, "");
      if ((text === "发布" || text === "发表") && !el.disabled) {
        const rect = el.getBoundingClientRect();
        return { ok: true, text, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      }
    }
    return { ok: false };
  });

  if (!buttonInfo?.ok) throw new Error("没有找到企鹅号发布按钮");

  // Use CDP-level click (more reliable than el.click())
  await page.click(buttonInfo.x, buttonInfo.y);
  console.log("[企鹅号] 已点击发布按钮");
  await sleep(3000);
  await page.screenshot(path.join(evidenceDir, "qiehao-after-publish-click.png")).catch(() => undefined);

  // Step 2: Check for confirm dialog (like toutiao/baijiahao)
  let confirmDialog;
  try {
    confirmDialog = await page.evaluateFunction(() => {
      const visible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      };
      const dialogs = Array.from(document.querySelectorAll(".el-dialog, [class*='dialog'], [class*='modal'], [class*='popup'], [class*='confirm']"))
        .filter(visible);
      const publishDialog = dialogs.find((d) => /发布|发表|确认/.test(d.textContent || ""));
      if (!publishDialog) return { found: false };
      const buttons = Array.from(publishDialog.querySelectorAll("button, [role='button'], div, span"));
      const btn = buttons.find((b) => {
        const text = (b.textContent || "").replace(/\s+/g, "");
        const disabled = b.disabled || b.getAttribute("aria-disabled") === "true" || /disabled/.test(String(b.className || ""));
        if (disabled || /取消|关闭/.test(text)) return false;
        return /^(发布|发表|确定|确认)$/.test(text);
      });
      if (!btn || !visible(btn)) return { found: true, button: false };
      const rect = btn.getBoundingClientRect();
      return { found: true, button: true, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
  } catch (e) {
    confirmDialog = { found: false };
  }

  if (confirmDialog?.found && confirmDialog?.button) {
    console.log("[企鹅号] 发现确认对话框，点击确认...");
    await beforeSubmit?.();
    await page.click(confirmDialog.x, confirmDialog.y);
    await sleep(7000);
    try {
      await page.screenshot(path.join(evidenceDir, "qiehao-after-confirm.png"));
    } catch (navError) {
      console.log("[企鹅号] 页面已导航（发布成功常见现象）");
    }
  } else {
    // No confirm dialog — just wait for page to settle
    await sleep(5000);
  }

  // Step 3: Verify via API (like toutiao/baijiahao)
  const result = await page.evaluateFunction(async (title) => {
    const normalize = (value) => String(value || "").replace(/\s+/g, "").toLowerCase();
    try {
      // Try article list API
      const response = await fetch("https://om.qq.com/main/article/list?pageSize=10&pageIndex=1", { credentials: "include" });
      const data = await response.json();
      const articles = data?.data?.list || data?.list || data?.data?.articles || [];
      const expected = normalize(title);
      const matched = articles.find((item) => {
        const itemTitle = normalize(item.title || item.articleTitle || item.name);
        return itemTitle === expected || itemTitle.includes(expected) || expected.includes(itemTitle);
      });
      if (matched) {
        return {
          success: true,
          url: matched.article_url || matched.share_url || matched.url || matched.link || "",
          title: matched.title || matched.articleTitle || "",
          status: matched.status_desc || matched.status || matched.state || ""
        };
      }
    } catch {}

    // Fallback: check if page navigated to article list or success page
    const body = document.body?.innerText || "";
    const url = location.href;
    const onListPage = /articleManage|article.list|management\/article/.test(url);
    const hasAuditStatus = /审核中|审核通过|已发布/.test(body);
    const hasArticleTitle = expected && body.includes(title);
    const success = onListPage || hasAuditStatus || hasArticleTitle;
    return { success, url, title: "", status: success ? "submitted" : "unknown" };
  }, expectedTitle).catch(() => ({ success: false, url: "", title: "", status: "unknown" }));

  if (result?.success) {
    return { success: true, publishURL: result.url, message: `企鹅号已发布，状态：${result.status || "已提交"}` };
  }
  return {
    success: false,
    publishURL: result?.url || "",
    message: result?.status === "submitted"
      ? "企鹅号已提交发布，等待平台审核（未通过API验证）"
      : "企鹅号未确认发布成功，当前不能判定为发布成功"
  };
}

async function waitQiehaoEditorReady(page) {
  return page.waitForFunction(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const allInputs = Array.from(document.querySelectorAll("input, textarea, [contenteditable='true']")).filter(isVisible);
    const titleInput = allInputs.find((el) => /inputautogrowing|title|标题/i.test(el.className || ""))
      || document.querySelector("input[placeholder*='标题']")
      || document.querySelector("textarea[placeholder*='标题']")
      || document.querySelector("#title")
      || allInputs.find((el) => el.tagName === "INPUT" && el.type === "text");
    const editor = allInputs.find((el) => /ProseMirror|editor|contenteditable/i.test(el.className || ""))
      || allInputs.find((el) => el.getBoundingClientRect().height > 100)
      || document.querySelector("[contenteditable='true']")
      || document.querySelector("textarea");
    const titleValue = titleInput?.value || titleInput?.innerText || "";
    return {
      ready: Boolean(titleInput && editor) || /标题|正文|内容发布/.test(document.body?.innerText || ""),
      titleLength: titleValue.trim().length,
      body: (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 500)
    };
  }, [], 15000, 800).catch(() => null);
}

module.exports = {fillQiehaoEditor, uploadQiehaoCoverImage, hasQiehaoEditor, submitQiehao, waitQiehaoEditorReady};
