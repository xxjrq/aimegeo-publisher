const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { extractOverseasAccountProfile, isSameOverseasAccount } = require("../src/selfmedia/overseas-account-profile");
const { normalizePlatform } = require("../src/platform-account-sync");

function run(platform, context) {
  return vm.runInNewContext(`(${extractOverseasAccountProfile.toString()})(${JSON.stringify(platform)})`, context);
}

const box = (textContent = "", attrs = {}) => ({
  textContent,
  href: attrs.href || "",
  value: attrs.value || "",
  parentElement: attrs.parentElement || null,
  getAttribute: (name) => attrs[name] || "",
  getBoundingClientRect: () => ({ width: 40, height: 40 }),
  querySelector: (selector) => selector === "img" ? attrs.img || null : null
});

test("overseas sync keys normalize to their platform ids", () => {
  assert.equal(normalizePlatform("YouTube"), "youtube");
  assert.equal(normalizePlatform("Facebook"), "facebook");
  assert.equal(normalizePlatform("X"), "x");
  assert.equal(normalizePlatform("Instagram"), "instagram");
});

test("overseas account sync rejects a detected account change when a binding exists", () => {
  assert.equal(isSameOverseasAccount({ platform_user_id: "UC_old" }, { platform_user_id: "UC_new", username: "UC_new" }), false);
  assert.equal(isSameOverseasAccount({ username: "old_handle" }, { username: "new_handle" }), false);
  assert.equal(isSameOverseasAccount({ platform_user_id: "UC_same" }, { platform_user_id: "UC_same" }), true);
  assert.equal(isSameOverseasAccount({}, { platform_user_id: "new_account" }), true);
});

test("YouTube accepts only the signed-in Studio channel path plus own-channel UI", async () => {
  const avatar = box("", { alt: "Tianding Liao" });
  const context = {
    document: { title: "YouTube Studio", body: { innerText: "Your channel" }, images: [avatar],
      querySelector: (selector) => selector === "button#avatar-btn[aria-label='Account']" ? box() : null,
      querySelectorAll: (selector) => selector === "ytcp-navigation-drawer #left-nav img[alt]" ? [avatar] : [] },
    location: { href: "https://studio.youtube.com/channel/UCabcdefghijABCDEFGHIJKL/videos/upload", hostname: "studio.youtube.com", pathname: "/channel/UCabcdefghijABCDEFGHIJKL/videos/upload" }
  };
  const profile = await run("youtube", context);
  assert.equal(profile.platform_user_id, "UCabcdefghijABCDEFGHIJKL");
  assert.equal(profile.nickname, "Tianding Liao");
  assert.equal(profile.login_detected, true);
  context.location.hostname = "www.youtube.com";
  assert.equal((await run("youtube", context)).identity_verified, false);
});

test("Facebook binds the own profile only when CurrentUserInitialData USER_ID and Edit profile are visible", async () => {
  const context = {
    document: { title: "Facebook", body: { innerText: "Edit profile" }, scripts: [{ textContent: 'CurrentUserInitialData = {"USER_ID":"1000123456789","NAME":"Tianding Liao"};' }],
      querySelector: (selector) => selector === "h1" ? box("Tianding Liao") : null,
      querySelectorAll: () => [box("Edit profile")] },
    location: { href: "https://www.facebook.com/profile.php", hostname: "www.facebook.com", pathname: "/profile.php" }
  };
  const profile = await run("facebook", context);
  assert.equal(profile.platform_user_id, "1000123456789");
  assert.equal(profile.nickname, "Tianding Liao");
  assert.equal(profile.identity_verified, true);
  context.document.querySelectorAll = () => [];
  assert.equal((await run("facebook", context)).login_detected, false);
});

test("X requires both account switcher and the dedicated profile navigation link", async () => {
  const profileLink = box("Profile Tianding", { href: "https://x.com/tianding_geo" });
  const context = {
    document: { title: "X", body: { innerText: "Home" },
      querySelector: (selector) => selector === '[data-testid="SideNav_AccountSwitcher_Button"]' ? box() : null,
      querySelectorAll: (selector) => selector === 'a[data-testid="AppTabBar_Profile_Link"]' ? [profileLink] : [] },
    location: { href: "https://x.com/home", hostname: "x.com", pathname: "/home" }, URL
  };
  const profile = await run("x", context);
  assert.equal(profile.username, "tianding_geo");
  assert.equal(profile.identity_verified, true);
  context.document.querySelector = () => null;
  assert.equal((await run("x", context)).login_detected, false);
});

test("Instagram requires account edit route, username input, and logged-in account controls", async () => {
  const context = {
    document: { title: "Edit Profile", body: { innerText: "Edit profile Account Center" },
      querySelector: (selector) => selector === 'input[name="username"]' ? box("", { value: "tianding_geo" }) : null,
      querySelectorAll: () => [box("Submit")] },
    location: { href: "https://www.instagram.com/accounts/edit/", hostname: "www.instagram.com", pathname: "/accounts/edit/" }
  };
  const profile = await run("instagram", context);
  assert.equal(profile.platform_user_id, "tianding_geo");
  assert.equal(profile.identity_verified, true);
  context.location.pathname = "/tianding_geo/";
  assert.equal((await run("instagram", context)).login_detected, false);
});
