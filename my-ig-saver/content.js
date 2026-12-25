// Runs in the isolated world at document_idle.
// Receives harvested media from the MAIN-world interceptor, keeps an index,
// injects download UI, and hands jobs to the service worker.

(() => {
  const TAG = "__IGDL__";
  const DEBUG = false;

  // UI text lives in _locales/<locale>/messages.json. A missing key falls back
  // to the key name, so a broken string shows up instead of rendering blank.
  const i18n = (key, ...subs) => chrome.i18n.getMessage(key, subs.map(String)) || key;

  // Instagram's OWN aria-labels, which we match to decide where a button goes.
  // These are selectors, not copy: they must read exactly as Instagram writes
  // them, so they never move into _locales. Instagram renders them in the UI
  // language of the logged-in account, so the lists cover the languages this
  // extension ships. Best-effort — a candidate that never matches costs
  // nothing, a missing one means the button doesn't appear for that language.
  const IG_LABELS = {
    share: ["分享貼文", "分享", "傳送貼文", "傳送", "Share", "Share Post", "Send", "Send Post",
            "シェア", "投稿をシェア", "공유", "게시물 공유",
            "Chia sẻ", "Chia sẻ bài viết", "แชร์", "แชร์โพสต์"],
    // prev/next arrows — their presence is what identifies a carousel
    nav: ["下一步", "上一步", "回到上一張", "Next", "Go back", "Go Back",
          "次へ", "戻る", "前へ", "다음", "이전", "뒤로 가기",
          "Tiếp", "Tiếp theo", "Quay lại", "ถัดไป", "ย้อนกลับ"],
    // the ⋯ control in the story header
    menu: ["功能表", "More", "Options", "More options",
           "メニュー", "その他", "메뉴", "더 보기", "Menu", "Tùy chọn", "เมนู", "ตัวเลือก"],
    // the ⋯ / edit control on a saved-collection header
    options: ["更多選項", "選項", "更多", "Options", "More options", "More",
              "その他のオプション", "その他", "옵션 더 보기", "더 보기",
              "Tùy chọn khác", "Tùy chọn", "ตัวเลือกเพิ่มเติม", "ตัวเลือก"],
  };
  const labelSelector = (labels) => labels.map((l) => `svg[aria-label="${l}"]`).join(",");

  // id -> media item. Survives SPA navigation within the page session.
  const index = new Map();
  // lowercased username -> numeric user id, filled by the interceptor from any
  // owner it walks past. web_profile_info is the endpoint IG throttles hardest,
  // so every hit here is one request we don't have to spend.
  const userIdCache = new Map();

  if (DEBUG) console.log("[IGDL] content script loaded @", location.pathname);
  window.addEventListener("message", (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data;
    if (!d || d.source !== TAG) return;
    if (d.kind === "users") {
      for (const u of d.users) if (u.username) userIdCache.set(u.username.toLowerCase(), u.id);
      return;
    }
    if (d.kind !== "media") return;
    for (const item of d.items) index.set(item.id, item);
    if (DEBUG) console.log("[IGDL] content recv", d.items.length, "items, index now", index.size);
    // Media arrival can reveal that an already-rendered post is a carousel or
    // video without mutating the DOM, so trigger a full pass on the next tick.
    fullScan = true;
    scheduleUpdate();
  });

  function currentProfile() {
    // /username/ (plus its Posts / Reels / Tagged tabs) -> "username";
    // ignore reserved top-level paths.
    const m = location.pathname.match(/^\/([^/]+)(?:\/(?:reels|tagged))?\/?$/);
    if (!m) return null;
    const reserved = new Set(["explore", "reels", "direct", "stories", "accounts", "p", "reel"]);
    const u = m[1].toLowerCase();
    return reserved.has(u) ? null : m[1];
  }

  // ---------- "Download All" button on profile header ----------
  let profileWrap = null;
  let btn = null;
  let scanning = false;

  // Shared "Pack as ZIP" preference synced with popup settings & storage.
  let packZip = true;
  const packZipInputs = new Set();
  function syncPackZip(val) {
    packZip = val !== false;
    for (const cb of packZipInputs) {
      if (cb.isConnected) cb.checked = packZip;
      else packZipInputs.delete(cb);
    }
  }
  chrome.storage.local.get("packZip").then((s) => syncPackZip(s.packZip)).catch(() => {});

  function makePackZipToggle() {
    const lbl = document.createElement("label");
    lbl.className = "igdl-zip-toggle";
    lbl.title = i18n("cTipPackZip");
    Object.assign(lbl.style, {
      display: "inline-flex", alignItems: "center", gap: "5px",
      fontSize: "13px", fontWeight: "500", cursor: "pointer",
      userSelect: "none", whiteSpace: "nowrap", color: "inherit",
      fontFamily: "-apple-system,'Segoe UI','Microsoft JhengHei',sans-serif",
    });
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = packZip;
    Object.assign(cb.style, {
      width: "15px", height: "15px", margin: "0",
      accentColor: "#833AB4", cursor: "pointer",
    });
    cb.addEventListener("change", () => {
      syncPackZip(cb.checked);
      chrome.storage.local.set({ packZip: cb.checked });
    });
    packZipInputs.add(cb);
    const txt = document.createElement("span");
    txt.textContent = i18n("cPackZip");
    lbl.appendChild(cb);
    lbl.appendChild(txt);
    return { lbl, cb };
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function refreshProfileButton() {
    if (scanning) return; // scan loop owns the button label while running
    const username = currentProfile();
    if (!username) {
      if (profileWrap) { profileWrap.remove(); profileWrap = null; btn = null; }
      return;
    }

    const header = document.querySelector("header section") || document.querySelector("header");
    if (!header) return;

    if (!profileWrap) {
      profileWrap = document.createElement("div");
      profileWrap.id = "igdl-profile-wrap";
      Object.assign(profileWrap.style, {
        display: "inline-flex", alignItems: "center", gap: "10px",
        flexWrap: "wrap", marginTop: "10px",
      });
      btn = document.createElement("button");
      btn.id = "igdl-download-all";
      Object.assign(btn.style, {
        padding: "8px 16px",
        borderRadius: "8px",
        border: "none",
        color: "#fff",
        fontWeight: "600",
        fontSize: "14px",
        cursor: "pointer",
        background: "linear-gradient(135deg,#833AB4,#FD1D1D,#F77737)",
      });
      btn.addEventListener("click", () => onDownloadClick(currentProfile()));
      const { lbl } = makePackZipToggle();
      profileWrap.appendChild(btn);
      profileWrap.appendChild(lbl);
    }
    if (!profileWrap.isConnected || profileWrap.parentElement !== header) {
      header.appendChild(profileWrap);
    }
    const label = "⬇ " + i18n("cBtnDownloadAll");
    if (btn.textContent !== label) btn.textContent = label; // avoid needless DOM writes
  }

  // Resolve the user id and fetch the whole timeline directly (IG's own feed
  // request doesn't pass through our hook), paginating via max_id.
  async function onDownloadClick(username) {
    if (!username || scanning) return;

    scanning = true;
    if (btn) { btn.disabled = true; btn.textContent = i18n("cLoading"); }
    showOverlay({ title: `@${username}`, status: i18n("cStatusLoading"), statusColor: "#6a3aa4", pct: 0, info: i18n("cInfoReadingList") });
    try {
      let items = [];
      try {
        const uid = await resolveUserId(username);
        items = await fetchSavedAll(`https://www.instagram.com/api/v1/feed/user/${uid}/`, (n) => {
          if (btn) btn.textContent = i18n("cLoadingN", n);
          showOverlay({ info: i18n("cLoadedN", n) });
        });
      } catch (err) {
        toast(i18n("cLoadFail", err.message));
        hideOverlay(0);
        return;
      }

      if (!items.length) {
        toast(i18n("cNoPosts"));
        hideOverlay(0);
        return;
      }

      if (btn) btn.textContent = i18n("cSending");
      showOverlay({ title: `@${username}`, status: i18n("cStatusPreparing"), statusColor: "#444", pct: 0, info: i18n("cInfoSendingN", items.length) });
      try {
        await startJobBg(username, items);
        toast(i18n("cStartedUser", username, items.length));
      } catch (err) {
        toast(i18n("cFail", err.message));
      }
    } finally {
      scanning = false;
      if (btn) btn.disabled = false;
      refreshProfileButton();
    }
  }

  // Send a startJob to the background and surface its {ok:false} reply as a
  // throw — the background records the failure but resolves the message
  // round-trip normally, so callers must check the response.
  async function startJobBg(username, items) {
    const res = await chrome.runtime.sendMessage({ type: "startJob", username, items });
    if (res && res.ok === false) throw new Error(res.error || i18n("cBgFail"));
  }

  async function startGifBg(item) {
    const res = await chrome.runtime.sendMessage({
      type: "startGif", username: item.username || "instagram", item,
    });
    if (res && res.ok === false) throw new Error(res.error || i18n("cBgFail"));
  }

  // Reduce a post to the one video the encoder needs. A carousel may hold
  // several; the visible slide can't be told apart from its blob src, so the
  // first video wins.
  async function convertToGif(code) {
    const item = await resolvePostItem(code);
    if (!item) throw new Error(i18n("cUnknownPost"));
    const file = item.files.find((f) => f.isVideo);
    if (!file) throw new Error(i18n("cNoVideo"));
    await startGifBg({ ...item, files: [{ ...file, index: 1 }] });
    toast(i18n("cGifStarted"));
  }

  async function gifFromLooseMedia(el) {
    const code = codeAround(el);
    if (code) { await convertToGif(code); return; }
    const video = el.tagName === "VIDEO" ? el : el.parentElement?.querySelector("video");
    const url = video && (video.currentSrc || video.src);
    if (!/^https?:/.test(url || "")) throw new Error(i18n("cNoVideoSrc"));
    await startGifBg({
      id: "gif_" + Date.now().toString(36), code: null, username: "instagram",
      takenAt: Math.floor(Date.now() / 1000),
      files: [{ url, isVideo: true, index: 1 }],
    });
    toast(i18n("cGifStarted"));
  }

  // A post holds a video if one is rendered, or if the intercepted media index
  // says so — either signal can arrive first, depending on the page.
  function hasVideo(scope, code) {
    if (scope && scope.querySelector("video")) return true;
    const it = [...index.values()].find((x) => x.code === code);
    return !!(it && it.files.some((f) => f.isVideo));
  }

  // ---------- per-media download badges (hover ⬇ on each photo / video) ----------
  function currentPostCode() {
    // Matches /p/CODE/, /reel/CODE/, /reels/CODE/, as well as /<user>/p/CODE/
    // and /<user>/reel/CODE/ when opening a post/reel from a profile grid.
    const m = location.pathname.match(/^\/(?:[^/]+\/)?(?:p|reel|reels)\/([^/?#]+)/);
    if (!m) return null;
    // /reels/audio/<id>/ is an audio page, not a post; "audio" is not a shortcode.
    if (m[1] === "audio") return null;
    return m[1];
  }

  async function startSingle(item, who) {
    return startJobBg(item.username || who, [item]);
  }

  // index first (interceptor / full-page mode), then a direct media fetch (modal mode).
  async function resolvePostItem(code) {
    const hit = [...index.values()].find((it) => it.code === code);
    return hit || (await fetchPostByCode(code));
  }

  function makeDlBadge(title) {
    const b = document.createElement("button");
    b.className = "igdl-badge";
    b.textContent = "⬇";
    b.title = title || i18n("cBtnDownload");
    Object.assign(b.style, {
      position: "absolute", left: "8px", top: "8px", zIndex: "9999",
      width: "34px", height: "34px", borderRadius: "50%", border: "none",
      color: "#fff", fontSize: "15px", fontWeight: "700", cursor: "pointer",
      fontFamily: SAVED_FONT, background: SAVED_GRADIENT,
      boxShadow: "0 2px 8px rgba(0,0,0,.45)", opacity: "0", transition: "opacity .12s",
      display: "flex", alignItems: "center", justifyContent: "center",
    });
    return b;
  }

  // Same badge, stacked under the ⬇ one. "GIF" needs a smaller face than the
  // single-glyph labels to stay inside the 34px circle.
  function makeGifBadge(top) {
    const b = makeDlBadge(i18n("cTipGif"));
    b.textContent = "GIF";
    Object.assign(b.style, { top: top + "px", fontSize: "11px", letterSpacing: "-.4px" });
    return b;
  }

  function attachHoverBadge(host, b) {
    if (getComputedStyle(host).position === "static") host.style.position = "relative";
    host.appendChild(b);
    host.addEventListener("mouseenter", () => { if (!b.dataset.busy) b.style.opacity = "1"; });
    host.addEventListener("mouseleave", () => { if (!b.dataset.busy) b.style.opacity = "0"; });
  }

  async function runBadge(b, fn) {
    if (b.dataset.busy) return;
    const label = b.textContent; // badges may carry custom glyphs, not just ⬇
    b.dataset.busy = "1"; b.style.opacity = "1"; b.textContent = "…";
    try { await fn(); }
    catch (err) { toast(i18n("cFail", err.message)); }
    finally { b.textContent = label; delete b.dataset.busy; b.style.opacity = "0"; }
  }

  // Collect matches of `selector` inside each root, plus the closest matching
  // ancestor of the root itself — a node added deep inside an existing match
  // (e.g. an <img> landing inside an already-present grid <a>) must still
  // surface that match. roots = [document] means a full-document scan.
  function scopedMatches(roots, selector) {
    const out = new Set();
    for (const root of roots) {
      if (root === document) {
        for (const el of document.querySelectorAll(selector)) out.add(el);
        continue;
      }
      if (!root.isConnected) continue;
      const anc = root.closest(selector);
      if (anc) out.add(anc);
      for (const el of root.querySelectorAll(selector)) out.add(el);
    }
    return out;
  }

  // Grid thumbnails (profile, saved, explore, related) are <a href="/p/CODE">.
  function injectGridBadges(roots = [document]) {
    for (const a of scopedMatches(roots, 'a[href*="/p/"],a[href*="/reel/"],a[href*="/reels/"]')) {
      const href = a.getAttribute("href") || "";
      const m = href.match(/\/(?:p|reel|reels)\/([^/?#]+)/);
      // /reels/audio/<id>/ matches the selector but "audio" is not a shortcode.
      if (!m || m[1] === "audio" || !a.querySelector("img")) continue;
      const r = a.getBoundingClientRect();
      if (r.width < 80 || r.height < 80) continue; // skip tiny inline links
      const code = m[1];

      if (!a.querySelector(":scope > .igdl-dl")) {
        a.dataset.igdlBadge = "1";
        const b = makeDlBadge(i18n("cTipDlPost"));
        b.classList.add("igdl-dl");
        b.addEventListener("click", (e) => {
          e.preventDefault(); e.stopPropagation();
          runBadge(b, async () => {
            const item = await resolvePostItem(code);
            if (!item) { toast(i18n("cCantFindPost")); return; }
            await startSingle(item, code);
            toast(i18n("cStartedPost"));
          });
        });
        attachHoverBadge(a, b);
      }

      // A /reel/ permalink is always a video; a /p/ one only if the index says so.
      // Re-checked on later sweeps so /p/ videos gain GIF once JSON arrives.
      if ((/\/reels?\//.test(href) || hasVideo(null, code)) && !a.querySelector(":scope > .igdl-gif")) {
        const g = makeGifBadge(48);
        g.classList.add("igdl-gif");
        g.addEventListener("click", (e) => {
          e.preventDefault(); e.stopPropagation();
          runBadge(g, () => convertToGif(code));
        });
        attachHoverBadge(a, g);
      }
    }
  }

  // ----- single post / Reel: buttons in the action bar, right of Share -----
  // Action-bar style button (icon-like, blends with IG's own buttons) + tooltip.
  function makeBarBtn(label, title) {
    const b = document.createElement("button");
    b.className = "igdl-bar";
    b.textContent = label;
    b.title = title; // native hover tooltip, like the other buttons
    Object.assign(b.style, {
      display: "inline-flex", alignItems: "center", alignSelf: "center",
      flexShrink: "0", marginLeft: "6px", padding: "5px 10px", borderRadius: "8px",
      border: "none", color: "#fff", fontSize: "13px", fontWeight: "700",
      cursor: "pointer", whiteSpace: "nowrap", fontFamily: SAVED_FONT,
      background: SAVED_GRADIENT, boxShadow: "0 2px 6px rgba(0,0,0,.25)",
    });
    return b;
  }

  async function runBar(b, fn) {
    if (b.dataset.busy) return;
    b.dataset.busy = "1"; const t = b.textContent; b.textContent = "…";
    try { await fn(); }
    catch (err) { toast(i18n("cFail", err.message)); }
    finally { b.textContent = t; delete b.dataset.busy; }
  }

  const SHARE_LABEL_SET = new Set(IG_LABELS.share.map((l) => l.toLowerCase()));

  function findShareAnchor(scope) {
    for (const svg of scope.querySelectorAll("svg[aria-label]")) {
      if (SHARE_LABEL_SET.has((svg.getAttribute("aria-label") || "").toLowerCase()))
        return svg.closest('div[role="button"],button,a') || svg.parentElement;
    }
    for (const el of scope.querySelectorAll('div[role="button"][aria-label],button[aria-label],a[aria-label]')) {
      if (SHARE_LABEL_SET.has((el.getAttribute("aria-label") || "").toLowerCase()) && el.querySelector("svg"))
        return el;
    }
    return null;
  }

  // Carousel iff the prev/next arrows exist OR the intercepted media index
  // already reports multiple slides for this shortcode.
  function isCarousel(scope) {
    return IG_LABELS.nav.some((l) => scope.querySelector(`[aria-label="${l}"]`));
  }

  function isCarouselPost(scope, code) {
    if (isCarousel(scope)) return true;
    const it = [...index.values()].find((x) => x.code === code);
    return !!(it && it.files.length > 1);
  }

  async function downloadWholePost(code) {
    const item = await resolvePostItem(code);
    if (!item) throw new Error(i18n("cUnknownPost"));
    await startSingle(item, item.username || code);
    toast(i18n("cStarted"));
  }

  // The slide currently centered within a post block (for carousel "this one").
  function visibleMediaEl(scope) {
    const els = [...scope.querySelectorAll("img,video")].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width >= 180 && r.height >= 180;
    });
    if (!els.length) return null;
    const cx = window.innerWidth / 2;
    return els.sort((a, c) => {
      const ra = a.getBoundingClientRect(), rc = c.getBoundingClientRect();
      return Math.abs((ra.left + ra.right) / 2 - cx) - Math.abs((rc.left + rc.right) / 2 - cx);
    })[0];
  }

  async function downloadThisSlide(scope, code) {
    const item = await resolvePostItem(code);
    if (!item) throw new Error(i18n("cUnknownPost"));
    if (item.files.length <= 1) { await startSingle(item, item.username || code); toast(i18n("cStartedPlain")); return; }
    // carousel: the shown image's CDN url is the exact slide
    const el = visibleMediaEl(scope);
    const url = el && (el.currentSrc || el.src);
    if (el && el.tagName === "IMG" && /^https?:/.test(url || "")) {
      await startSingle({ id: item.id, code: item.code, username: item.username, takenAt: item.takenAt,
        files: [{ url, isVideo: false, index: 1 }] }, item.username || code);
      toast(i18n("cStartedSlide"));
      return;
    }
    // video slide (blob src) can't be isolated reliably — grab the whole album
    await startSingle(item, item.username || code);
    toast(i18n("cVideoSlideFallback"));
  }

  // The post's own shortcode, read from a permalink inside the article (feed),
  // or the page URL on a /p/ page.
  function postCodeOf(art) {
    const a = art.querySelector('a[href*="/p/"],a[href*="/reel/"],a[href*="/reels/"]');
    const m = a && a.getAttribute("href").match(/\/(?:p|reel|reels)\/([^/?#]+)/);
    return (m && m[1] !== "audio") ? m[1] : currentPostCode();
  }

  function badgeFallback(art, code, label) {
    if (art.querySelector(":scope > .igdl-fallback")) return;
    const b = makeDlBadge(label);
    b.classList.add("igdl-bar", "igdl-fallback");
    b.addEventListener("click", (e) => {
      e.preventDefault(); e.stopPropagation();
      runBadge(b, () => downloadWholePost(code));
    });
    attachHoverBadge(art, b);
  }

  // Add Download (and Download all for carousels) to one post block's action
  // bar, right of Share. Re-verifies DOM presence rather than trusting a
  // one-shot flag so React re-renders or late-mounting Share/carousel controls
  // never leave the post without buttons.
  function addPostButton(art, forcedCode = null) {
    const code = forcedCode || postCodeOf(art);
    if (!code) return; // not a media post block (e.g. a suggestions card)
    const carousel = isCarouselPost(art, code);

    const mk = (lbl, title, fn) => {
      const b = makeBarBtn(lbl, title);
      b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); runBar(b, fn); });
      return b;
    };

    const existingBox = art.querySelector(".igdl-box");
    if (existingBox && existingBox.isConnected) {
      // Upgrade a single-button bar in place if carousel arrows / media index
      // arrived after the initial injection.
      if (carousel && existingBox.dataset.carousel !== "1") {
        existingBox.dataset.carousel = "1";
        const first = existingBox.querySelector("button");
        const dlThis = mk(i18n("cBtnDownload"), i18n("cTipThisSlide"), () => downloadThisSlide(art, code));
        const dlAll = mk(i18n("cBtnDownloadAll"), i18n("cTipWholeAlbum"), () => downloadWholePost(code));
        if (first) {
          existingBox.replaceChild(dlThis, first);
          existingBox.insertBefore(dlAll, dlThis.nextSibling);
        } else {
          existingBox.appendChild(dlThis);
          existingBox.appendChild(dlAll);
        }
      }
      return;
    }

    const label = carousel ? i18n("cBtnDownloadAll") : i18n("cBtnDownload");
    const share = findShareAnchor(art);
    if (!share) { badgeFallback(art, code, label); return; }

    // Share is now present — remove any earlier hover fallback badge.
    art.querySelectorAll(":scope > .igdl-fallback").forEach((el) => el.remove());

    // Climb to the share button's wrapper that sits directly in the action-row
    // container (the element holding the like/comment/share icons together). On
    // /p/ that's a <section>; on the home feed it's an extra wrapping <div>. We
    // count DISTINCT aria-labels (like/comment/share) rather than raw <svg>s,
    // because the opened-post Share button holds two identical svgs (animation
    // states) — counting raw svgs would stop the climb one level too low.
    const distinctLabels = (el) => {
      const s = new Set();
      el.querySelectorAll("svg[aria-label]").forEach((svg) => s.add(svg.getAttribute("aria-label")));
      el.querySelectorAll('div[role="button"][aria-label],button[aria-label]').forEach((btnEl) => {
        if (btnEl.querySelector("svg")) s.add(btnEl.getAttribute("aria-label"));
      });
      return s.size;
    };
    let node = share;
    while (node.parentElement && distinctLabels(node.parentElement) < 2) {
      node = node.parentElement;
    }
    const row = node.parentElement;
    if (!row) { badgeFallback(art, code, label); return; }
    if (getComputedStyle(row).display.includes("flex")) row.style.flexWrap = "nowrap";

    // Instagram's action bar can place a share count (e.g. "3731", "2.6萬")
    // right after the Share button as a sibling. Advance past any short
    // non-icon text sibling so our buttons sit after the count rather than
    // splitting the Share icon from its number (and colliding with the count's
    // negative left margin).
    let anchor = node;
    let cur = node.nextSibling;
    while (cur) {
      if (cur.nodeType === 3) {
        const text = (cur.textContent || "").trim();
        if (!text) { cur = cur.nextSibling; continue; } // ignore inter-element whitespace
        if (text.length > 20) break;
        anchor = cur;
        cur = cur.nextSibling;
        continue;
      }
      if (cur.nodeType !== 1) break;
      if (cur.classList.contains("igdl-bar") || cur.querySelector("svg,img")) break;
      const text = (cur.textContent || "").trim();
      if (!text || text.length > 20) break;
      anchor = cur;
      cur = cur.nextSibling;
    }

    const buttons = carousel
      ? [mk(i18n("cBtnDownload"), i18n("cTipThisSlide"), () => downloadThisSlide(art, code)),
         mk(i18n("cBtnDownloadAll"), i18n("cTipWholeAlbum"), () => downloadWholePost(code))]
      : [mk(i18n("cBtnDownload"), i18n("cBtnDownload"), () => downloadWholePost(code))];

    const box = document.createElement("span");
    box.className = "igdl-bar igdl-box"; // igdl-box is where injectGifButtons appends
    box.dataset.carousel = carousel ? "1" : "";
    Object.assign(box.style, {
      display: "inline-flex", alignItems: "center",
      marginLeft: anchor !== node ? "4px" : "0",
    });
    for (const b of buttons) box.appendChild(b);
    row.insertBefore(box, anchor.nextSibling);
    art.dataset.igdlBadge = "1";
  }

  // On standalone /p/CODE/ or /reel/CODE/ pages and modal dialogs, Instagram
  // sometimes renders the post without an <article> tag. Return that scope so
  // the action bar still gets Download / Download all / GIF buttons. Skip on
  // the vertical /reels/ feed, which is owned by injectReelsButtons.
  function activePostPageScope() {
    if (/^\/reels(\/|$)/.test(location.pathname)) return null;
    const dialogs = [...document.querySelectorAll('div[role="dialog"]')];
    const dlg = dialogs.reverse().find((d) => findShareAnchor(d));
    const root = dlg || document.querySelector("main");
    if (!root) return null;
    const innerArt = root.querySelector("article");
    if (innerArt && findShareAnchor(innerArt)) return innerArt;
    return findShareAnchor(root) ? root : null;
  }

  // Every post block on the page (single post, feed, etc.) gets its own button.
  function injectSingleButton(roots = [document]) {
    for (const art of scopedMatches(roots, "article")) addPostButton(art);
    const pageCode = currentPostCode();
    if (pageCode) {
      const scope = activePostPageScope();
      if (scope) addPostButton(scope, pageCode);
    }
  }

  function addGifToScope(scope, code) {
    if (!code || !hasVideo(scope, code)) return;
    const box = scope.querySelector(".igdl-box");
    if (box) {
      if (box.dataset.igdlGif) return;
      box.dataset.igdlGif = "1";
      const b = makeBarBtn("GIF", i18n("cTipGif"));
      b.addEventListener("click", (e) => {
        e.preventDefault(); e.stopPropagation();
        runBar(b, () => convertToGif(code));
      });
      box.appendChild(b);
    } else if (!scope.dataset.igdlGif) {
      scope.dataset.igdlGif = "1";
      // no action bar found (badgeFallback path) — hover badge under the ⬇ one
      const g = makeGifBadge(48);
      g.classList.add("igdl-bar");
      g.addEventListener("click", (e) => {
        e.preventDefault(); e.stopPropagation();
        runBadge(g, () => convertToGif(code));
      });
      attachHoverBadge(scope, g);
    }
  }

  // GIF buttons ride a separate pass from the Download ones: whether a post
  // holds a video is usually unknown on the first sweep (both the <video>
  // element and the intercepted index land later), so this keeps re-checking
  // each post until it finds one, rather than deciding once and never again.
  function injectGifButtons(roots = [document]) {
    if (/^\/stories\//.test(location.pathname)) return; // story videos are blob streams
    for (const art of scopedMatches(roots, "article")) {
      addGifToScope(art, postCodeOf(art));
    }
    const pageCode = currentPostCode();
    if (pageCode) {
      const scope = activePostPageScope();
      if (scope) addGifToScope(scope, pageCode);
    }
  }

  // ----- catch-all: hover badge on any large media the other injectors miss -----
  // Covers photos/videos outside <article> blocks and grid permalinks (e.g.
  // suggested-reels trays, odd layouts). Icons and avatars are excluded by
  // size, circular shape, and alt text.
  // Instagram's own alt text, in the UI languages this extension ships.
  const AVATAR_ALT_RE =
    /大頭貼|頭像|profile picture|profile photo|プロフィール写真|프로필 사진|ảnh đại diện|รูปโปรไฟล์/i;

  function isExcludedMedia(el, r) {
    if (r.width < 180 || r.height < 180) return true; // icons / thumbnails
    if (AVATAR_ALT_RE.test(el.getAttribute("alt") || "")) return true;
    // circular clip on the element or a tight wrapper = avatar / highlight ring
    // (IG often rounds a wrapping div rather than the media element itself)
    let n = el;
    for (let i = 0; i < 3 && n; i++, n = n.parentElement) {
      const nr = n.getBoundingClientRect();
      if (nr.width > r.width + 8 || nr.height > r.height + 8) break; // loose wrapper, not a clip
      const br = parseFloat(getComputedStyle(n).borderRadius) || 0;
      if (br >= nr.width / 2 - 2) return true;
    }
    return false;
  }

  // Post shortcode for `el`, climbing ancestors. Returns a code only when the
  // scope contains exactly ONE distinct code — a scope spanning several posts
  // (feed column, suggestion tray) would otherwise resolve to a neighbour's
  // permalink and silently download the wrong post.
  function codeAround(el, depth = 8) {
    for (let s = el, i = 0; i < depth && s && s !== document.body; i++, s = s.parentElement) {
      const codes = new Set();
      for (const a of s.querySelectorAll('a[href*="/reel/"],a[href*="/reels/"],a[href*="/p/"]')) {
        const m = a.getAttribute("href").match(/\/(?:p|reel|reels)\/([^/?#]+)/);
        if (m && m[1] !== "audio") codes.add(m[1]);
      }
      if (codes.size === 1) return [...codes][0];
      if (codes.size > 1) return null; // ambiguous — don't guess
    }
    return null;
  }

  async function downloadLooseMedia(el) {
    const code = codeAround(el);
    if (code) {
      const item = await resolvePostItem(code);
      if (item) {
        if (item.files.length <= 1) {
          await startSingle(item, item.username || code);
          toast(i18n("cStartedPlain"));
          return;
        }
        // carousel: the clicked element IS the slide — its CDN url is exact
        const url = el.currentSrc || el.src;
        if (el.tagName === "IMG" && /^https?:/.test(url || "")) {
          await startSingle({ id: item.id, code: item.code, username: item.username,
            takenAt: item.takenAt, files: [{ url, isVideo: false, index: 1 }] }, item.username || code);
          toast(i18n("cStartedSlide"));
          return;
        }
        await startSingle(item, item.username || code); // video slide → whole album
        toast(i18n("cVideoSlideFallback"));
        return;
      }
    }
    // no post context: fetch the displayed source directly
    const url = el.currentSrc || el.src;
    if (!/^https?:/.test(url || "")) throw new Error(i18n("cNoMediaSrc"));
    await startSingle({
      id: "media_" + Date.now().toString(36), code: null, username: "instagram",
      takenAt: Math.floor(Date.now() / 1000),
      files: [{ url, isVideo: el.tagName === "VIDEO", index: 1 }],
    }, "instagram");
    toast(i18n("cStartedPlain"));
  }

  function injectLooseMediaBadges(roots = [document]) {
    // story viewer has its own header Download / Download all (and its videos
    // are blob-src streams a direct fetch can't reach); the reels feed is
    // fully covered by injectReelsButtons (badging poster imgs there would
    // stack a second badge on already-badged cards)
    if (/^\/stories\//.test(location.pathname)) return;
    if (/^\/reels(\/|$)/.test(location.pathname)) return;
    for (const el of scopedMatches(roots, "img,video")) {
      if (el.dataset.igdlMedia) continue;
      if (el.closest("article")) continue; // addPostButton territory
      if (el.closest('a[href*="/p/"],a[href*="/reel/"],a[href*="/reels/"]')) continue; // grid badges
      if (el.closest(".igdl-bar,.igdl-badge")) continue; // our own UI
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) continue; // not laid out yet; periodic full scan retries
      if (isExcludedMedia(el, r)) continue;
      const host = el.parentElement;
      if (!host) continue;
      el.dataset.igdlMedia = "1";
      // one badge set per host: sibling media (video + its poster img) share
      // a parent and would otherwise stack badges at the same coordinates
      if (host.querySelector(":scope > .igdl-badge")) continue;

      const b = makeDlBadge(i18n("cTipThisMedia"));
      b.addEventListener("click", (e) => {
        e.preventDefault(); e.stopPropagation();
        runBadge(b, () => downloadLooseMedia(el));
      });
      attachHoverBadge(host, b);

      // inside a carousel (prev/next arrows on an ancestor) → offer "all" too
      let carScope = null;
      for (let s = el.parentElement, i = 0; s && s !== document.body && i < 6; s = s.parentElement, i++) {
        if (isCarousel(s)) { carScope = s; break; }
      }
      if (carScope) {
        const all = makeDlBadge(i18n("cTipCarousel"));
        all.textContent = "⇓";
        all.style.top = "48px";
        all.addEventListener("click", (e) => {
          e.preventDefault(); e.stopPropagation();
          runBadge(all, async () => {
            const code = codeAround(el);
            if (!code) { toast(i18n("cCantFindCarousel")); return; }
            await downloadWholePost(code);
          });
        });
        attachHoverBadge(host, all);
      }

      // The poster <img> and its <video> share a host, so only one of them
      // reaches this point — ask the host, not the element that got here.
      if (el.tagName === "VIDEO" || host.querySelector("video")) {
        const g = makeGifBadge(carScope ? 88 : 48); // below whatever is stacked above
        g.addEventListener("click", (e) => {
          e.preventDefault(); e.stopPropagation();
          runBadge(g, () => gifFromLooseMedia(el));
        });
        attachHoverBadge(host, g);
      }
    }
  }

  // Reels feed (/reels/): reels there aren't wrapped in <article>, so
  // injectSingleButton misses them. Anchor on each <video> and climb to the
  // reel card — the outermost ancestor still the same size as the video (IG
  // class names are obfuscated, so size is the only stable signal). An
  // always-visible ⬇ badge is pinned to the card's bottom-left. The URL
  // tracks the visible reel (/reels/<code>/), so the shortcode is read at
  // click time rather than at inject time.
  function reelCardOf(video) {
    const vr = video.getBoundingClientRect();
    if (vr.width < 150 || vr.height < 150) return null; // preview / not laid out yet
    let card = video.parentElement;
    let node = video.parentElement;
    while (node && node !== document.body) {
      const r = node.getBoundingClientRect();
      if (r.width > vr.width + 60 || r.height > vr.height + 60) break;
      card = node;
      node = node.parentElement;
    }
    return card;
  }

  // Pull a post/reel shortcode out of any permalink anchor inside `scope`.
  function codeFromEl(scope) {
    if (!scope) return null;
    for (const a of scope.querySelectorAll('a[href*="/reel/"],a[href*="/reels/"],a[href*="/p/"]')) {
      const m = a.getAttribute("href").match(/\/(?:p|reel|reels)\/([^/?#]+)/);
      if (m && m[1] !== "audio") return m[1];
    }
    return null;
  }

  // Resolve the real reel shortcode from the clicked card's DOM. The size-based
  // card can exclude the side action bar (where the permalink lives), so widen
  // the search scope up a few ancestors, taking the first match nearest the card.
  function reelCodeFromDom(card) {
    let scope = card;
    for (let i = 0; i < 5 && scope && scope !== document.body; i++, scope = scope.parentElement) {
      const c = codeFromEl(scope);
      if (c) return c;
    }
    return null;
  }

  function injectReelsButtons(roots = [document]) {
    if (!/^\/reels(\/|$)/.test(location.pathname)) return;
    if (location.pathname.startsWith("/reels/audio/")) return;
    for (const video of scopedMatches(roots, "video")) {
      if (video.closest("article")) continue; // regular post blocks are addPostButton's job
      const card = reelCardOf(video);
      if (!card || card.querySelector(":scope > .igdl-bar")) continue;
      const b = makeDlBadge(i18n("cTipThisReel"));
      b.classList.add("igdl-bar");
      Object.assign(b.style, { left: "12px", top: "auto", bottom: "12px", opacity: "1" });
      b.addEventListener("click", (e) => {
        e.preventDefault(); e.stopPropagation();
        runBar(b, async () => {
          // Prefer the card's own permalink (robust on /reels/audio/ and when the
          // address bar lags the visible reel); fall back to the URL shortcode.
          const code = reelCodeFromDom(card) || currentPostCode();
          if (!code) { toast(i18n("cCantFindPost")); return; }
          await downloadWholePost(code);
        });
      });

      // reels are always video, so the GIF badge is unconditional here
      const g = makeGifBadge(0);
      g.classList.add("igdl-bar");
      Object.assign(g.style, { left: "54px", top: "auto", bottom: "12px", opacity: "1" });
      g.addEventListener("click", (e) => {
        e.preventDefault(); e.stopPropagation();
        runBar(g, async () => {
          const code = reelCodeFromDom(card) || currentPostCode();
          if (!code) { toast(i18n("cCantFindPost")); return; }
          await convertToGif(code);
        });
      });

      if (getComputedStyle(card).position === "static") card.style.position = "relative";
      card.appendChild(b);
      card.appendChild(g);
    }
  }

  // Story viewer: Download / Download all in the header, right of the account
  // name (the avatar / username / time row), matching the post action buttons.
  const MENU_LABEL_SET = new Set(IG_LABELS.menu.map((l) => l.toLowerCase()));
  function findStoryMenu() {
    for (const svg of document.querySelectorAll("svg[aria-label]")) {
      if (MENU_LABEL_SET.has((svg.getAttribute("aria-label") || "").toLowerCase())) return svg;
    }
    for (const el of document.querySelectorAll('div[role="button"][aria-label],button[aria-label]')) {
      if (MENU_LABEL_SET.has((el.getAttribute("aria-label") || "").toLowerCase()) && el.querySelector("svg")) return el;
    }
    return null;
  }

  function injectStoryHeaderBtns() {
    const user = currentStoryUser();
    if (!user) return;
    // the ⋯ menu marks the story header controls
    const menu = findStoryMenu();
    if (!menu) return;
    // header row = nearest ancestor of the menu that also holds the username link
    let row = menu.parentElement;
    while (row && !row.querySelector('a[role="link"][href^="/"], a[href^="/"]')) row = row.parentElement;
    if (!row || row.querySelector(".igdl-story")) return;
    // account-info cluster = the header-row child containing the username link
    let info = row.querySelector('a[role="link"][href^="/"]') || row.querySelector('a[href^="/"]');
    while (info && info.parentElement !== row) info = info.parentElement;
    if (!info) return;

    const mk = (lbl, title, fn) => {
      const b = makeBarBtn(lbl, title);
      b.classList.add("igdl-story");
      b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); runBar(b, fn); });
      return b;
    };
    const box = document.createElement("span");
    box.className = "igdl-bar igdl-story";
    Object.assign(box.style, { display: "inline-flex", alignItems: "center" });
    box.appendChild(mk(i18n("cBtnDownload"), i18n("cTipThisStory"), downloadCurrentStory));
    box.appendChild(mk(i18n("cBtnDownloadAll"), i18n("cTipAllStories"), downloadAllStories));
    row.insertBefore(box, info.nextSibling);
  }

  // ---------- "Download saved collection" button ----------
  // Saved pages: /<me>/saved/all-posts/ or /<me>/saved/<name>/<id>/ . IG's own
  // feed request for these (/api/v1/feed/collection/<id>/posts/) doesn't pass
  // through our fetch hook, so instead we call that endpoint ourselves and
  // paginate via max_id — gets the whole collection without any scrolling.
  const IG_APP_ID = "936619743392459"; // Instagram web app id (stable)

  function currentSavedCollection() {
    const m = location.pathname.match(/^\/[^/]+\/saved\/([^/]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }

  // Resolve the paginated feed endpoint for the saved page we're on.
  function savedEndpoint() {
    const m = location.pathname.match(/\/saved\/[^/]+\/(\d+)/); // collection has a numeric id
    if (m) return `https://www.instagram.com/api/v1/feed/collection/${m[1]}/posts/`;
    if (/\/saved\/all-posts\/?$/.test(location.pathname))
      return "https://www.instagram.com/api/v1/feed/saved/posts/";
    return null;
  }

  function csrfToken() {
    const m = document.cookie.match(/csrftoken=([^;]+)/);
    return m ? m[1] : "";
  }

  function bestUrl(node, key) {
    const c = node?.[key];
    const arr = key === "image_versions2" ? c?.candidates : c;
    if (!Array.isArray(arr) || !arr.length) return null;
    return arr.reduce((a, b) => ((a?.width || 0) >= (b?.width || 0) ? a : b)).url;
  }

  function extractSavedMedia(node) {
    if (!node) return null;
    const id = node.id || node.pk || node.code;
    if (!id) return null;
    const username = node.user?.username || node.owner?.username || null;
    const takenAt = node.taken_at || node.taken_at_timestamp || null;
    const code = node.code || node.shortcode || null;

    const files = [];
    const kids = node.carousel_media;
    if (Array.isArray(kids) && kids.length) {
      kids.forEach((ch, i) => {
        const url = bestUrl(ch, "video_versions") || bestUrl(ch, "image_versions2");
        if (url) files.push({ url, isVideo: !!bestUrl(ch, "video_versions"), index: i + 1 });
      });
    } else {
      const url = bestUrl(node, "video_versions") || bestUrl(node, "image_versions2");
      if (url) files.push({ url, isVideo: !!bestUrl(node, "video_versions"), index: 1 });
    }
    if (!files.length) return null;
    return { id: String(id), code, username, takenAt, files };
  }

  // Page through the saved/collection feed until more_available is false.
  async function fetchSavedAll(endpoint, onProgress) {
    const out = [];
    let maxId = null;
    for (let guard = 0; guard < 300; guard++) {
      const url = endpoint + (maxId ? `?max_id=${encodeURIComponent(maxId)}` : "");
      let data;
      try {
        data = await (await igFetch(url)).json();
      } catch (err) {
        // Throttled part-way through: keep the pages we already have instead of
        // throwing away hundreds of posts. Only a failure on page 1 is fatal.
        if (!out.length) throw err;
        break;
      }
      for (const it of data.items || []) {
        const item = extractSavedMedia(it.media || it);
        if (item) out.push(item);
      }
      onProgress(out.length);
      if (!data.more_available || !data.next_max_id) break;
      maxId = data.next_max_id;
      await sleep(350); // gentle pacing to avoid rate limiting
    }
    return out;
  }

  // The "⋯ / 編輯" options button on a saved-collection header. We anchor our
  // button just left of it. aria-label is locale-dependent, so match several.
  function findSavedAnchor() {
    const labels = IG_LABELS.options;
    for (const svg of document.querySelectorAll("svg[aria-label]")) {
      if (!labels.includes(svg.getAttribute("aria-label"))) continue;
      if (svg.offsetParent === null) continue; // hidden
      // prefer the clickable wrapper; fall back to the svg's container element.
      const btn = svg.closest('div[role="button"],button,a') || svg.parentElement;
      if (btn) return btn;
    }
    return null;
  }

  // The collection-name heading on a saved-collection page; we anchor our button
  // just to its right.
  function findSavedNameAnchor() {
    const coll = currentSavedCollection();
    const cands = document.querySelectorAll("main h1, main h2, main h3, section h1, section h2, section h3, h1, h2, h3");
    // prefer the heading whose text is exactly the collection name
    for (const h of cands) {
      if (h.offsetParent !== null && coll && h.textContent.trim() === coll) return h;
    }
    // fallback: first visible heading
    for (const h of cands) {
      if (h.offsetParent !== null && h.textContent.trim()) return h;
    }
    return null;
  }

  const SAVED_GRADIENT = "linear-gradient(135deg,#833AB4,#FD1D1D,#F77737)";
  const SAVED_FONT = "-apple-system,'Segoe UI','Microsoft JhengHei',sans-serif";

  function styleSavedInline() {
    if (savedWrap.dataset.mode === "inline") return;
    savedWrap.dataset.mode = "inline";
    Object.assign(savedWrap.style, {
      position: "static", left: "", bottom: "", zIndex: "", boxShadow: "none",
      background: "transparent", padding: "0", borderRadius: "0",
      display: "inline-flex", alignItems: "center", alignSelf: "center", gap: "8px",
      margin: "0 0 0 10px", verticalAlign: "middle",
    });
    Object.assign(savedBtn.style, {
      margin: "0", padding: "6px 12px", borderRadius: "8px", border: "none",
      color: "#fff", fontWeight: "600", fontSize: "13px", cursor: "pointer",
      whiteSpace: "nowrap", fontFamily: SAVED_FONT, background: SAVED_GRADIENT,
    });
    if (savedZipLbl) savedZipLbl.style.color = "inherit";
  }

  function styleSavedFixed() {
    if (savedWrap.dataset.mode === "fixed") return;
    savedWrap.dataset.mode = "fixed";
    Object.assign(savedWrap.style, {
      position: "fixed", left: "20px", bottom: "20px", zIndex: "99999", margin: "0",
      display: "inline-flex", alignItems: "center", gap: "10px",
      background: "rgba(28,28,30,.92)", padding: "6px 12px 6px 6px", borderRadius: "12px",
      boxShadow: "0 4px 16px rgba(0,0,0,.3)",
    });
    Object.assign(savedBtn.style, {
      margin: "0", padding: "10px 16px", borderRadius: "10px", border: "none", color: "#fff",
      fontWeight: "600", fontSize: "14px", cursor: "pointer",
      whiteSpace: "nowrap", fontFamily: SAVED_FONT, background: SAVED_GRADIENT,
    });
    if (savedZipLbl) savedZipLbl.style.color = "#fff";
  }

  let savedWrap = null, savedBtn = null, savedZipLbl = null, savedBusy = false;
  function refreshSavedButton() {
    const coll = currentSavedCollection();
    if (!coll) {
      if (savedWrap) { savedWrap.remove(); savedWrap = null; savedBtn = null; savedZipLbl = null; }
      return;
    }
    if (savedBusy) return; // click handler owns the label while working
    // Already placed inline (the ideal spot) for THIS collection and still
    // attached: skip the whole-document anchor scans. Navigating to another
    // collection changes `coll`, so the button re-anchors next to the new
    // heading. Fixed-mode placement stays eligible for re-anchoring so it can
    // upgrade to inline when the heading appears.
    if (savedWrap && savedWrap.isConnected && savedWrap.dataset.mode === "inline" && savedWrap.dataset.coll === coll) return;

    if (!savedWrap) {
      savedWrap = document.createElement("span");
      savedWrap.id = "igdl-saved-wrap";
      savedBtn = document.createElement("button");
      savedBtn.id = "igdl-saved";
      savedBtn.addEventListener("click", onSavedClick);
      const { lbl } = makePackZipToggle();
      savedZipLbl = lbl;
      savedWrap.appendChild(savedBtn);
      savedWrap.appendChild(lbl);
    }

    const nameH = findSavedNameAnchor();
    const optAnchor = findSavedAnchor();
    if (nameH) {
      // place just to the RIGHT of the collection-name heading
      if (savedWrap.parentElement !== nameH.parentElement || savedWrap.previousElementSibling !== nameH) {
        nameH.parentElement.insertBefore(savedWrap, nameH.nextSibling);
      }
      styleSavedInline();
    } else if (optAnchor) {
      // fallback: left of the ⋯ options button
      if (savedWrap.parentElement !== optAnchor.parentElement || savedWrap.nextElementSibling !== optAnchor) {
        optAnchor.parentElement.insertBefore(savedWrap, optAnchor);
      }
      styleSavedInline();
    } else {
      if (savedWrap.parentElement !== document.body) document.body.appendChild(savedWrap);
      styleSavedFixed();
    }
    savedWrap.dataset.coll = coll;
    savedBtn.textContent = "⬇ " + i18n("cBtnSaved");
  }

  async function onSavedClick() {
    if (savedBusy) return;
    const endpoint = savedEndpoint();
    const folder = currentSavedCollection() || "saved";
    if (!endpoint) {
      toast(i18n("cSavedIdFail"));
      return;
    }

    savedBusy = true;
    savedBtn.disabled = true;
    showOverlay({ title: i18n("cSavedTitle", folder), status: i18n("cStatusLoading"), statusColor: "#6a3aa4", pct: 0, info: i18n("cInfoReadingList") });
    let items = [];
    try {
      items = await fetchSavedAll(endpoint, (n) => {
        savedBtn.textContent = i18n("cLoadingN", n);
        showOverlay({ info: i18n("cLoadedN", n) });
      });
    } catch (err) {
      toast(i18n("cSavedLoadFail", err.message));
      hideOverlay(0);
      savedBusy = false; savedBtn.disabled = false; refreshSavedButton();
      return;
    }

    if (!items.length) {
      toast(i18n("cSavedEmpty"));
      hideOverlay(0);
      savedBusy = false; savedBtn.disabled = false; refreshSavedButton();
      return;
    }

    savedBtn.textContent = i18n("cSending");
    showOverlay({ title: i18n("cSavedTitle", folder), status: i18n("cStatusPreparing"), statusColor: "#444", pct: 0, info: i18n("cInfoSendingN", items.length) });
    try {
      await startJobBg(folder, items);
      toast(i18n("cSavedStarted", folder, items.length));
    } catch (err) {
      toast(i18n("cFail", err.message));
    } finally {
      savedBusy = false; savedBtn.disabled = false; refreshSavedButton();
    }
  }

  // ---------- "Download stories" buttons ----------
  // On /stories/<user>/ we take whatever the interceptor caught of IG's own reel
  // request; if it caught nothing we resolve the user id and fetch the reel
  // ourselves. Two modes: "all" = every active story; "one" = the story in the URL.
  function currentStoryUser() {
    const m = location.pathname.match(/^\/stories\/([^/]+)/);
    if (!m || m[1] === "highlights") return null; // highlights not supported
    return decodeURIComponent(m[1]);
  }
  function currentStoryId() {
    const m = location.pathname.match(/^\/stories\/[^/]+\/([^/]+)/);
    return m ? m[1] : null;
  }

  // IG throttles its private endpoints per session and answers 429 for minutes
  // afterwards, so a single attempt is not evidence that the call can't work.
  const RETRY_STATUS = new Set([429, 503]);

  async function igFetch(url, attempts = 3) {
    let last;
    for (let i = 0; ; i++) {
      const res = await fetch(url, {
        credentials: "include",
        headers: {
          "X-IG-App-ID": IG_APP_ID,
          "X-Requested-With": "XMLHttpRequest",
          "X-CSRFToken": csrfToken(),
        },
      });
      if (res.ok) return res;
      if (!RETRY_STATUS.has(res.status) || i === attempts - 1) { last = res; break; }
      // Retry-After is in seconds when IG sends it at all; cap the wait so a
      // silly value can't leave the button stuck on "…".
      const after = Number(res.headers.get("Retry-After")) * 1000;
      await sleep(Math.min(after > 0 ? after : 1500 * (i + 1), 8000));
    }
    // A throttle is worth saying plainly — the user can retry later and win.
    // Otherwise name the endpoint: this helper serves several APIs, so a bare
    // status doesn't say which one IG rejected.
    const err = new Error(
      RETRY_STATUS.has(last.status)
        ? i18n("cRateLimited")
        : "HTTP " + last.status + " @ " + new URL(url).pathname
    );
    err.status = last.status;
    throw err;
  }

  async function igApiGet(url) {
    return (await igFetch(url)).json();
  }

  // A post shortcode is the media pk encoded in base64 (IG alphabet). Decode it
  // so we can hit /media/<pk>/info/ directly (used when the post isn't indexed,
  // e.g. the modal/popup view that loads via an un-hooked fetch).
  function shortcodeToId(sc) {
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let id = 0n;
    for (const ch of sc) {
      const v = A.indexOf(ch);
      if (v < 0) return null;
      id = id * 64n + BigInt(v);
    }
    return id.toString();
  }

  async function fetchPostByCode(code) {
    if (!code) return null;
    const pk = shortcodeToId(code);
    if (!pk) return null;
    const data = await igApiGet(`https://www.instagram.com/api/v1/media/${pk}/info/`);
    const node = data?.items?.[0];
    return node ? extractSavedMedia(node) : null;
  }

  async function resolveUserId(username) {
    const key = username.toLowerCase();
    if (userIdCache.has(key)) return userIdCache.get(key);
    for (const it of index.values()) {
      if (it.ownerId && it.username && it.username.toLowerCase() === key) return it.ownerId;
    }
    const data = await igApiGet(`https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`);
    const id = data?.data?.user?.id;
    if (!id) throw new Error(i18n("cNoUserId"));
    userIdCache.set(key, id);
    return id;
  }

  // The wrapper around a reel keeps moving (reels_media / reels[id] / a GraphQL
  // alias), so when the known shapes miss, sweep the response for media nodes
  // instead of reporting "no stories" because only the container was renamed.
  function sweepMedia(root) {
    const out = [];
    const seen = new Set();
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object" || seen.has(node)) continue;
      seen.add(node);
      if (node.image_versions2 || node.video_versions || node.carousel_media) {
        const item = extractSavedMedia(node);
        if (item) { out.push(item); continue; } // slides are already in files[]
      }
      for (const k in node) {
        const v = node[k];
        if (v && typeof v === "object") stack.push(v);
      }
    }
    return out;
  }

  async function fetchStoryItems(userId) {
    const data = await igApiGet(`https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${userId}`);
    const reel = data?.reels_media?.[0] || data?.reels?.[userId];
    const out = [];
    for (const node of reel?.items || []) {
      const item = extractSavedMedia(node); // story items carry image/video_versions
      if (item) out.push(item);
    }
    const items = out.length ? out : sweepMedia(data);
    items.sort((a, b) => (a.takenAt || 0) - (b.takenAt || 0));
    return items;
  }

  // A story page URL ends in the story's own media pk, and /media/<pk>/info/
  // answers with the media itself *and* its owner id — one request that both
  // rescues the visible story and unlocks the reel endpoint, without spending
  // anything on web_profile_info.
  async function storyFromUrl() {
    const sid = currentStoryId();
    if (!sid || !/^\d+$/.test(sid)) return null;
    const data = await igApiGet(`https://www.instagram.com/api/v1/media/${sid}/info/`);
    const node = data?.items?.[0];
    if (!node) return null;
    const pk = node.user?.pk || node.user?.id;
    return { id: pk ? String(pk) : null, item: extractSavedMedia(node) };
  }

  // Zero-request last resort: read the displayed story off the page, so even a
  // fully throttled session saves something. Story videos play from a blob/MSE
  // source that can't be fetched back, so this only ever recovers photos.
  function storyItemFromDom() {
    let best = null;
    for (const img of document.querySelectorAll("img")) {
      const url = img.currentSrc || img.src;
      if (!/^https:/.test(url || "")) continue;
      const r = img.getBoundingClientRect();
      if (isExcludedMedia(img, r)) continue; // avatars, rings, icons
      const area = r.width * r.height;
      if (!best || area > best.area) best = { url, area };
    }
    if (!best) return null;
    return {
      id: "story_" + (currentStoryId() || Date.now().toString(36)),
      code: null,
      username: currentStoryUser(),
      takenAt: Math.floor(Date.now() / 1000),
      files: [{ url: best.url, isVideo: false, index: 1 }],
    };
  }

  // Story items the interceptor already harvested from IG's own reel request
  // (or the SSR'd inline JSON on a direct hit of /stories/<user>/). `isStory`
  // keeps this from picking up ordinary posts by the same account.
  function storyItemsFromIndex(user) {
    const key = user.toLowerCase();
    const uid = userIdCache.get(key);
    const out = [];
    for (const it of index.values()) {
      if (!it.isStory) continue;
      // match on either attribute: which one a reel carries varies by response
      if ((it.username && it.username.toLowerCase() === key) || (uid && it.ownerId === uid)) out.push(it);
    }
    out.sort((a, b) => (a.takenAt || 0) - (b.takenAt || 0));
    return out;
  }

  // Four sources, cheapest first. The intercepted reel costs nothing and can't
  // be refused, so it wins; the story page issues its own reels_media call, so
  // an empty index right after a click is a race, not an absence — wait it out.
  // Then the URL's own media pk, then the full reel, then the pixels on screen.
  async function collectStoryItems(user) {
    for (let i = 0; i < 8; i++) {
      const seen = storyItemsFromIndex(user);
      if (seen.length) return seen;
      await sleep(250);
    }

    const one = await storyFromUrl().catch(() => null);
    if (one?.id) userIdCache.set(user.toLowerCase(), one.id);

    let items = [];
    try {
      items = await fetchStoryItems(await resolveUserId(user));
    } catch (err) {
      if (!one?.item) throw err; // nothing to fall back on — report the real cause
    }
    if (items.length) return items;
    if (one?.item) return [one.item];
    const dom = storyItemFromDom();
    return dom ? [dom] : [];
  }

  // Download just the story currently shown (used by the on-media hover badge).
  async function downloadCurrentStory() {
    const user = currentStoryUser();
    if (!user) return;
    let items = await collectStoryItems(user);
    const sid = currentStoryId();
    if (sid) {
      items = items.filter((it) => { const pk = String(it.id).split("_")[0]; return sid === it.id || sid === pk; });
    } else {
      items = items.slice(0, 1); // first story has no id in the URL
    }
    // The reel loaded but no id matched — the one on screen is still the one
    // the user asked for, so read it off the page rather than give up.
    if (!items.length) {
      const dom = storyItemFromDom();
      if (dom) items = [dom];
    }
    if (!items.length) { toast(i18n("cStoryUnknown")); return; }
    await startJobBg(`stories_${user}`, items);
    toast(i18n("cStoryStarted"));
  }

  // Download every active story of the current user.
  async function downloadAllStories() {
    const user = currentStoryUser();
    if (!user) return;
    const items = await collectStoryItems(user);
    if (!items.length) { toast(i18n("cNoStories")); return; }
    await startJobBg(`stories_${user}`, items);
    toast(i18n("cStoriesStarted", user, items.length));
  }

  // ---------- toast ----------
  let toastEl = null, toastTimer = null;
  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      Object.assign(toastEl.style, {
        position: "fixed", left: "50%", bottom: "24px", transform: "translateX(-50%)",
        background: "#262626", color: "#fff", padding: "10px 16px", borderRadius: "10px",
        fontSize: "13px", zIndex: 100000, maxWidth: "320px", textAlign: "center",
        boxShadow: "0 4px 16px rgba(0,0,0,.3)", pointerEvents: "none", transition: "opacity .2s",
      });
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.opacity = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.opacity = "0"; }, 4000);
  }

  // ---------- top-right live progress overlay ----------
  let ov = null, ovBar = null, ovTitle = null, ovStatus = null, ovInfo = null, ovHideTimer = null;

  function ensureOverlay() {
    if (ov) return;
    ov = document.createElement("div");
    Object.assign(ov.style, {
      position: "fixed", top: "16px", right: "16px", zIndex: 100001, width: "260px",
      background: "#1c1c1e", color: "#fff", borderRadius: "12px", padding: "14px",
      boxShadow: "0 6px 24px rgba(0,0,0,.35)", fontSize: "13px", opacity: "0",
      fontFamily: "-apple-system,'Segoe UI','Microsoft JhengHei',sans-serif",
      transition: "opacity .3s", pointerEvents: "none",
    });
    ov.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px">
        <span data-r="title" style="font-weight:600">Downloader for Instagram</span>
        <span style="display:flex;align-items:center;gap:6px">
          <span data-r="status" style="font-size:11px;padding:2px 8px;border-radius:10px;background:#444"></span>
          <span data-r="close" style="cursor:pointer;color:#999;font-size:15px;line-height:1;padding:0 2px">&#x2715;</span>
        </span>
      </div>
      <div style="height:6px;background:#333;border-radius:3px;overflow:hidden;margin-bottom:8px">
        <div data-r="bar" style="height:100%;width:0;background:linear-gradient(90deg,#833AB4,#FD1D1D);transition:width .3s"></div>
      </div>
      <div data-r="info" style="font-size:12px;color:#bbb"></div>`;
    document.body.appendChild(ov);
    ovBar = ov.querySelector('[data-r="bar"]');
    ovTitle = ov.querySelector('[data-r="title"]');
    ovStatus = ov.querySelector('[data-r="status"]');
    ovInfo = ov.querySelector('[data-r="info"]');
    ov.querySelector('[data-r="close"]').addEventListener("click", () => hideOverlay(0));
  }

  function showOverlay({ title, status, statusColor, pct, info }) {
    ensureOverlay();
    clearTimeout(ovHideTimer);
    if (title != null) ovTitle.textContent = title;
    if (status != null) ovStatus.textContent = status;
    if (statusColor) ovStatus.style.background = statusColor;
    if (pct != null) ovBar.style.width = Math.max(0, Math.min(100, pct)) + "%";
    if (info != null) ovInfo.textContent = info;
    ov.style.opacity = "1";
    ov.style.pointerEvents = "auto";
  }

  function hideOverlay(delay = 0) {
    if (!ov) return;
    clearTimeout(ovHideTimer);
    const hide = () => {
      if (!ov) return;
      ov.style.opacity = "0";
      ov.style.pointerEvents = "none";
    };
    if (delay <= 0) hide();
    else ovHideTimer = setTimeout(hide, delay);
  }

  // Live download progress comes from the background task table via storage.
  const STATUS_TEXT = {
    running: i18n("cStatusRunning"), paused: i18n("cStatusPaused"),
    stopping: i18n("cStatusStopping"), done: i18n("cStatusDone"), stopped: i18n("cStatusStopped"),
  };
  const STATUS_COLOR = { running: "#1565c0", paused: "#e65100", stopping: "#e65100", done: "#2e7d32", stopped: "#c62828" };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.packZip) syncPackZip(changes.packZip.newValue);
    if (!changes.tasks) return;
    const list = changes.tasks.newValue || [];
    if (!list.length) { hideOverlay(0); return; }
    const active = list.filter((t) => ["running", "paused", "stopping"].includes(t.status))
                       .sort((a, b) => b.createdAt - a.createdAt)[0];
    const t = active || list.slice().sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!t) return;
    const pct = t.total ? Math.round((t.done / t.total) * 100) : 0;
    showOverlay({
      title: `@${t.username}`,
      status: STATUS_TEXT[t.status] || t.status,
      statusColor: STATUS_COLOR[t.status] || "#444",
      pct,
      // a GIF job counts frames, not files — same shape the popup uses
      info: (t.kind === "gif"
        ? i18n("cInfoFrames", t.done, t.total)
        : i18n("cInfoFiles", t.done, t.total, t.posts))
        + (t.failed ? " · " + i18n("pFailed", t.failed) : "")
        + (t.error ? " · " + t.error : ""),
    });
    // Stay visible after finishing; user closes it via the ✕ button.
  });

  // React to SPA route changes + late-loaded DOM. Debounced: IG mutates the DOM
  // constantly, and our own button writes are themselves mutations — running the
  // handler synchronously per mutation caused a feedback loop that froze the tab.
  // Mutation ticks scan only the nodes added since the last tick — the page
  // grows without bound during infinite scroll, so whole-document rescans per
  // tick are O(n²) over a session. Route changes and the initial run still do
  // full-document scans as a safety net.
  let updateTimer = null;
  let pendingRoots = new Set(); // elements added since last tick
  let fullScan = true; // first tick scans everything
  let tickCount = 0;

  function scheduleUpdate() {
    if (updateTimer) return;
    updateTimer = setTimeout(() => {
      updateTimer = null;
      // Periodic full scan: catches elements that became eligible through a
      // pure layout/size change (grid cells growing past the 80px floor, reel
      // cards finishing layout) with no addedNodes to put them in a root set.
      if (++tickCount % 15 === 0) fullScan = true;
      const roots = fullScan ? [document] : [...pendingRoots].filter((n) => n.isConnected);
      fullScan = false;
      pendingRoots.clear();
      refreshProfileButton();
      injectStoryHeaderBtns();
      refreshSavedButton();
      if (roots.length) {
        injectSingleButton(roots);
        injectGifButtons(roots);
        injectReelsButtons(roots);
        injectGridBadges(roots);
        injectLooseMediaBadges(roots);
      }
    }, 400);
  }
  const obs = new MutationObserver((muts) => {
    if (!fullScan) {
      outer: for (const m of muts) {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue; // elements only
          pendingRoots.add(n);
          // past this size a single full scan is cheaper than N subtree scans
          if (pendingRoots.size > 200) { fullScan = true; pendingRoots.clear(); break outer; }
        }
      }
    }
    scheduleUpdate();
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });

  let lastPath = location.pathname;
  setInterval(() => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      // This branch runs full-document injector passes below, so drop any
      // pending scoped roots — they're covered.
      fullScan = false;
      pendingRoots.clear();
      // Clear ALL badge flags (grid <a> anchors included, not just articles)
      // and remove both bar buttons and grid badges, so re-used SPA nodes get
      // their badges re-injected instead of being skipped by the flag check.
      document.querySelectorAll("[data-igdl-badge]").forEach((el) => el.removeAttribute("data-igdl-badge"));
      document.querySelectorAll("[data-igdl-media]").forEach((el) => el.removeAttribute("data-igdl-media"));
      document.querySelectorAll("[data-igdl-gif]").forEach((el) => el.removeAttribute("data-igdl-gif"));
      document.querySelectorAll(".igdl-bar, .igdl-badge").forEach((e) => e.remove());
      refreshProfileButton();
      refreshSavedButton();
      injectSingleButton();
      injectGifButtons();
      injectReelsButtons();
      injectGridBadges();
      injectLooseMediaBadges();
      injectStoryHeaderBtns();
    }
  }, 800);

  refreshProfileButton();
  refreshSavedButton();
  injectSingleButton();
  injectGifButtons();
  injectReelsButtons();
  injectGridBadges();
  injectLooseMediaBadges();
  injectStoryHeaderBtns();
})();
