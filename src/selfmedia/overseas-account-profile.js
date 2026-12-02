/**
 * Read account identity from a small set of account-owner surfaces. This is
 * serialized into the existing Easy WebBridge page context, so keep it
 * self-contained and do not read cookies, storage, or credential fields.
 */
async function extractOverseasAccountProfile(platform) {
  const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const text = clean(document.body?.innerText || "").slice(0, 5000);
  const attr = (node, name) => clean(node?.getAttribute?.(name) || "");
  const result = {
    platform,
    platform_user_id: "",
    username: "",
    nickname: "",
    avatar_url: "",
    homepage_url: location.href,
    login_detected: false,
    identity_verified: false,
    page_title: document.title || "",
    page_url: location.href
  };

  if (platform === "youtube") {
    const channel = location.pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]{20,})(?:\/|$)/);
    const accountButton = document.querySelector("button#avatar-btn[aria-label='Account']");
    const channelImage = Array.from(document.querySelectorAll("ytcp-navigation-drawer #left-nav img[alt]"))
      .find((img) => attr(img, "alt") && img.getBoundingClientRect?.().width > 0);
    const channelName = attr(channelImage, "alt");
    if (location.hostname === "studio.youtube.com" && channel && accountButton && channelName) {
      result.platform_user_id = channel[1];
      result.username = channel[1];
      result.nickname = channelName;
      result.avatar_url = channelImage?.currentSrc || attr(channelImage, "src");
      result.homepage_url = `https://www.youtube.com/channel/${channel[1]}`;
      result.login_detected = true;
      result.identity_verified = true;
    }
  }

  if (platform === "facebook") {
    // Facebook's own page bootstrap includes CurrentUserInitialData. Read only
    // the explicit numeric USER_ID field; never inspect credential-like data.
    let userId = "";
    let profileName = "";
    for (const script of Array.from(document.scripts || []).slice(0, 250)) {
      const source = String(script.textContent || "").slice(0, 250000);
      const marker = source.indexOf("CurrentUserInitialData");
      if (marker < 0) continue;
      const excerpt = source.slice(marker, marker + 2000);
      const match = excerpt.match(/["']USER_ID["']\s*:\s*["']?(\d{5,})["']?/);
      if (!match) continue;
      userId = match[1];
      const name = excerpt.match(/"NAME"\s*:\s*("(?:[^"\\]|\\.)*")/);
      if (name) profileName = clean(JSON.parse(name[1]));
      break;
    }
    const editProfile = Array.from(document.querySelectorAll("a, button, [role='button']"))
      .some((node) => /^edit profile$/i.test(clean(node.textContent)));
    const ownProfilePath = location.hostname === "www.facebook.com"
      && /^\/profile\.php\/?$/.test(location.pathname);
    if (ownProfilePath && userId && editProfile && profileName) {
      result.platform_user_id = userId;
      result.username = userId;
      result.nickname = profileName;
      result.homepage_url = `https://www.facebook.com/profile.php?id=${userId}`;
      result.login_detected = true;
      result.identity_verified = true;
    }
  }

  if (platform === "x") {
    const accountSwitcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    const profileLink = Array.from(document.querySelectorAll('a[data-testid="AppTabBar_Profile_Link"]'))
      .find((node) => {
        try {
          const url = new URL(node.href || attr(node, "href"), location.href);
          return url.hostname === "x.com" && /^\/[^/]+\/?$/.test(url.pathname);
        } catch { return false; }
      });
    if (location.hostname === "x.com" && accountSwitcher && profileLink) {
      const url = new URL(profileLink.href || attr(profileLink, "href"), location.href);
      const handle = decodeURIComponent(url.pathname.split("/").filter(Boolean)[0] || "");
      const name = clean(profileLink.getAttribute("aria-label") || profileLink.textContent)
        .replace(/^(profile|profile tab)\s*/i, "").trim();
      if (/^[A-Za-z0-9_]{1,15}$/.test(handle) && !/^(home|explore|notifications|messages|settings|i)$/i.test(handle)) {
        result.platform_user_id = handle;
        result.username = handle;
        result.nickname = name || handle;
        result.homepage_url = url.origin + url.pathname;
        result.avatar_url = profileLink.querySelector("img")?.currentSrc || "";
        result.login_detected = true;
        result.identity_verified = true;
      }
    }
  }

  if (platform === "instagram") {
    const usernameInput = document.querySelector('input[name="username"]');
    const usernameField = clean(usernameInput?.value || usernameInput?.getAttribute("value"));
    const accountEditPath = location.hostname === "www.instagram.com"
      && /^\/accounts\/edit\/?$/.test(location.pathname);
    const accountCenter = /edit profile|account center/i.test(text);
    const saveButton = Array.from(document.querySelectorAll("button, [role='button']"))
      .some((node) => /^(submit|save)$/i.test(clean(node.textContent)));
    const main = document.querySelector("main, [role='main']");
    const username = usernameField || Array.from(document.querySelectorAll('a[href^="/"]'))
      .map((node) => attr(node, "href").match(/^\/([a-z0-9._]+)\/$/i)?.[1])
      .find((handle) => handle && Array.from(main?.querySelectorAll("span") || []).some((node) =>
        clean(node.textContent) === handle && /change photo/i.test(clean(node.parentElement?.parentElement?.parentElement?.innerText))));
    const profileImage = Array.from(document.images || []).find((img) => {
      const alt = attr(img, "alt");
      return alt && /profile picture/i.test(alt) && img.getBoundingClientRect?.().width > 0;
    });
    if (accountEditPath && username && accountCenter && saveButton) {
      result.platform_user_id = username;
      result.username = username;
      result.nickname = username;
      result.homepage_url = `https://www.instagram.com/${username}/`;
      result.avatar_url = profileImage?.currentSrc || "";
      result.login_detected = true;
      result.identity_verified = true;
    }
  }

  return result;
}

function isSameOverseasAccount(expected, detected) {
  const expectedID = String(expected?.platform_user_id || expected?.expected_platform_user_id || "").trim();
  const expectedUsername = String(expected?.username || expected?.expected_username || "").trim();
  const detectedID = String(detected?.platform_user_id || "").trim();
  const detectedUsername = String(detected?.username || "").trim();
  return !(expectedID && detectedID && expectedID.toLowerCase() !== detectedID.toLowerCase())
    && !(expectedUsername && detectedUsername && expectedUsername.toLowerCase() !== detectedUsername.toLowerCase());
}

module.exports = { extractOverseasAccountProfile, isSameOverseasAccount };
