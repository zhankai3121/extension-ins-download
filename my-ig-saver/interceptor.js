// Runs in the page's MAIN world at document_start.
// Patches fetch + XHR so we can read Instagram's JSON API/GraphQL responses
// and harvest media URLs, which we forward to the content script via postMessage.

(() => {
  const TAG = "__IGDL__";
  const DEBUG = false; // set false once stable
  if (DEBUG) console.log("[IGDL] interceptor MAIN world loaded @", location.pathname);

  // Keys under which IG nests a story reel. Matched on the key's tail so the
  // GraphQL aliases hit too (xdt_api__v1__feed__reels_media). Deliberately
  // narrow — `clips` or `items` would sweep ordinary Reels posts in as stories.
  const REEL_KEY_RE = /(^|_)(reels?(_media)?|tray)$/;

  // Walk an arbitrary JSON tree and pull out anything that looks like an IG
  // media node (post / reel / carousel child). IG nests these many ways, so we
  // recurse generically and key off the fields that identify a media item.
  //
  // Two things ride down the walk, because a story item routinely carries
  // neither of its own — both live on the reel that wraps it:
  //   user   — nearest enclosing owner, so the item can still be attributed
  //   inReel — whether we descended through a story reel, which is what marks
  //            an item ephemeral when `expiring_at` isn't repeated per item
  // Owners are also collected on their own: a username→id pair spares the
  // content script a call to web_profile_info, which IG throttles hardest.
  function harvest(root) {
    const out = [];
    const users = new Map(); // username -> id; a feed repeats its owner per post
    const seen = new Set();
    const stack = [{ node: root, user: null, inReel: false }];
    while (stack.length) {
      const { node, user, inReel } = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (seen.has(node)) continue;
      seen.add(node);

      let ctxUser = user;
      const owner = node.user || node.owner;
      if (owner && typeof owner === "object" && (owner.pk || owner.id) && owner.username) {
        ctxUser = owner;
        users.set(owner.username, String(owner.pk || owner.id));
      }
      const ctxReel = inReel || !!node.expiring_at;

      const looksLikeMedia =
        node.image_versions2 || node.video_versions || node.carousel_media;
      if (looksLikeMedia) {
        const item = extractMedia(node, ctxUser, ctxReel);
        if (item) out.push(item);
      }

      if (Array.isArray(node)) {
        for (const v of node) {
          if (v && typeof v === "object") stack.push({ node: v, user: ctxUser, inReel: ctxReel });
        }
      } else {
        for (const k in node) {
          if (k === "carousel_media" && looksLikeMedia) continue; // slides already in files[]
          const v = node[k];
          if (v && typeof v === "object") {
            stack.push({ node: v, user: ctxUser, inReel: ctxReel || REEL_KEY_RE.test(k) });
          }
        }
      }
    }
    return { items: out, users: [...users].map(([username, id]) => ({ username, id })) };
  }

  function bestImage(node) {
    const c = node?.image_versions2?.candidates;
    if (!Array.isArray(c) || !c.length) return null;
    // candidates are ordered largest-first; take the highest resolution.
    return c.reduce((a, b) => ((a?.width || 0) >= (b?.width || 0) ? a : b)).url;
  }

  function bestVideo(node) {
    const v = node?.video_versions;
    if (!Array.isArray(v) || !v.length) return null;
    return v.reduce((a, b) => ((a?.width || 0) >= (b?.width || 0) ? a : b)).url;
  }

  function extractMedia(node, ctxUser, inReel) {
    const id = node.id || node.pk || node.code;
    if (!id) return null;
    // Fall back to the enclosing reel's owner: story items often omit their own.
    const own = node.user || node.owner || node.caption?.user || ctxUser || null;
    const username = own?.username || null;
    const takenAt = node.taken_at || node.taken_at_timestamp || null;
    const code = node.code || node.shortcode || null;
    const pk = own?.pk || own?.id || null;
    const ownerId = pk ? String(pk) : null;
    // Only story items expire; this is what lets the content script tell a
    // story apart from a regular post by the same account in the index. When
    // the item doesn't repeat expiring_at, sitting inside a reel says the same.
    const isStory = !!node.expiring_at || !!inReel;

    const files = [];
    const children = node.carousel_media;
    if (Array.isArray(children) && children.length) {
      children.forEach((child, i) => {
        const url = bestVideo(child) || bestImage(child);
        if (url) files.push({ url, isVideo: !!bestVideo(child), index: i + 1 });
      });
    } else {
      const url = bestVideo(node) || bestImage(node);
      if (url) files.push({ url, isVideo: !!bestVideo(node), index: 1 });
    }
    if (!files.length) return null;

    return { id: String(id), code, username, ownerId, takenAt, isStory, files };
  }

  function send(items, users) {
    const origin = location.origin || "https://www.instagram.com";
    if (items.length) window.postMessage({ source: TAG, kind: "media", items }, origin);
    if (users.length) window.postMessage({ source: TAG, kind: "users", users }, origin);
  }

  function tryParse(text) {
    if (!text) return;
    const t = text.trim();
    if (t[0] !== "{" && t[0] !== "[") return;
    let json;
    try { json = JSON.parse(t); } catch { return; }
    try {
      const { items, users } = harvest(json);
      if (DEBUG && items.length) console.log("[IGDL] harvested", items.length, items.map((i) => i.code));
      send(items, users);
    } catch {}
  }

  // On direct navigation to a single post/reel, IG server-renders the media data
  // inline in <script type="application/json"> blocks and makes no API call, so
  // the fetch/XHR patches never see it. Scan those blocks once the DOM exists.
  function scanInlineJson() {
    try {
      const blocks = document.querySelectorAll('script[type="application/json"]');
      if (DEBUG) console.log("[IGDL] scanInlineJson: ", blocks.length, "json scripts");
      for (const s of blocks) tryParse(s.textContent);
    } catch {}
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scanInlineJson, { once: true });
  } else {
    scanInlineJson();
  }
  // Inline blocks can be injected slightly after first paint; retry a few times.
  [600, 1500, 3000].forEach((ms) => setTimeout(scanInlineJson, ms));

  // --- patch fetch ---
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    return origFetch.apply(this, args).then((res) => {
      try {
        const url = res.url || (typeof args[0] === "string" ? args[0] : args[0]?.url) || "";
        if (/instagram\.com\/(graphql|api)\//.test(url)) {
          res.clone().text().then(tryParse).catch(() => {});
        }
      } catch {}
      return res;
    });
  };

  // --- patch XHR ---
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__igUrl = url;
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener("load", () => {
      try {
        if ((!this.responseType || this.responseType === "text") && /instagram\.com\/(graphql|api)\//.test(this.__igUrl || "")) {
          tryParse(this.responseText);
        }
      } catch {}
    });
    return origSend.apply(this, args);
  };
})();
