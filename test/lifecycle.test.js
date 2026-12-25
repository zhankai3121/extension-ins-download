// Regression tests for background.js task lifecycle / blob URL cleanup /
// native Save-As flow, offscreen.js revocation + Unicode filename sanitization,
// lib/zip.js, lib/gif.js, and shortcodeToId.
//
// Run: node test/lifecycle.test.js

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = process.argv[2] || path.join(__dirname, "..", "my-ig-saver");
const bgSrc = fs.readFileSync(path.join(root, "background.js"), "utf8");
const offSrc = fs.readFileSync(path.join(root, "offscreen.js"), "utf8");
const zipSrc = fs.readFileSync(path.join(root, "lib", "zip.js"), "utf8");
const gifSrc = fs.readFileSync(path.join(root, "lib", "gif.js"), "utf8");
const contentSrc = fs.readFileSync(path.join(root, "content.js"), "utf8");

function loadZipLib() {
  const body = zipSrc.replace(/\bexport\s+function\b/g, "function");
  const ctx = { Uint8Array, Uint32Array, DataView, TextEncoder, Error };
  vm.createContext(ctx);
  vm.runInContext(body, ctx);
  return { buildZipParts: ctx.buildZipParts, buildZip: ctx.buildZip };
}

function loadGifLib() {
  const body = gifSrc.replace(/\bexport\s+function\b/g, "function");
  const ctx = {
    Uint8Array, Uint32Array, Int16Array, Float32Array,
    Map, Math, TextEncoder, Infinity,
  };
  vm.createContext(ctx);
  vm.runInContext(body, ctx);
  return { createGif: ctx.createGif };
}

function loadShortcodeToId() {
  const m = contentSrc.match(/function shortcodeToId\([\s\S]*?\n  \}/);
  if (!m) throw new Error("shortcodeToId not found in content.js");
  const ctx = { BigInt };
  vm.createContext(ctx);
  vm.runInContext(m[0], ctx);
  return ctx.shortcodeToId;
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

function makeStorage(initial = {}) {
  const store = { ...initial };
  return {
    store,
    get: async (keys) => {
      if (typeof keys === "string") return { [keys]: store[keys] };
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) out[k] = store[k];
        return out;
      }
      return { ...store };
    },
    set: async (obj) => Object.assign(store, obj),
    remove: async (keys) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
    },
  };
}

function loadBackground({ hasOffscreen = true, initialLocal = {}, initialSession = {}, downloadImpl, searchImpl, useFakeTimers = false } = {}) {
  const local = makeStorage(initialLocal);
  const session = makeStorage(initialSession);
  const sentMessages = [];
  const downloadCalls = [];
  let offscreenCloses = 0;
  let onMessage = null;
  let onDownloadChanged = null;
  let nextDlId = 1;
  const dlStates = new Map();
  const timers = new Map();
  let nextTimerId = 1;

  const chrome = {
    storage: { local, session },
    offscreen: {
      hasDocument: async () => hasOffscreen,
      createDocument: async () => { hasOffscreen = true; },
      closeDocument: async () => { hasOffscreen = false; offscreenCloses++; },
    },
    runtime: {
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: (fn) => { onMessage = fn; } },
      sendMessage: async (msg) => {
        sentMessages.push(msg);
        if (msg.type === "offscreenDownload" || msg.type === "offscreenGif" || msg.type === "offscreenControl") return { ack: true };
        return undefined;
      },
    },
    tabs: { create: () => {} },
    downloads: {
      onChanged: { addListener: (fn) => { onDownloadChanged = fn; } },
      download: async (opts) => {
        downloadCalls.push(opts);
        if (downloadImpl) return downloadImpl(opts, dlStates);
        const id = nextDlId++;
        dlStates.set(id, { id, state: "in_progress", ...opts });
        return id;
      },
      search: async ({ id }) => {
        if (searchImpl) return searchImpl(id, dlStates);
        const item = dlStates.get(id);
        return item ? [item] : [];
      },
    },
  };

  const fakeSetTimeout = (fn) => {
    const id = nextTimerId++;
    timers.set(id, fn);
    return id;
  };
  const fakeClearTimeout = (id) => { timers.delete(id); };
  const ctx = {
    chrome, console,
    setTimeout: useFakeTimers ? fakeSetTimeout : setTimeout,
    clearTimeout: useFakeTimers ? fakeClearTimeout : clearTimeout,
    Date, Math, Map, Set, Number, Error, Promise,
  };
  vm.createContext(ctx);
  vm.runInContext(bgSrc, ctx);

  return {
    local,
    session,
    sentMessages,
    downloadCalls,
    dlStates,
    get offscreenCloses() { return offscreenCloses; },
    get pendingTimerCount() { return timers.size; },
    fireTimers: async () => {
      for (const [id, fn] of [...timers.entries()]) {
        timers.delete(id);
        await fn();
      }
    },
    dispatchMessage: (msg) =>
      new Promise((resolve) => {
        const ret = onMessage(msg, {}, resolve);
        if (!ret) resolve(undefined);
      }),
    emitDownloadChanged: (delta) => onDownloadChanged(delta),
  };
}

function loadOffscreen() {
  let onMessage = null;
  const sent = [];
  const revoked = [];
  let blobSeq = 0;

  const chrome = {
    runtime: {
      onMessage: { addListener: (fn) => { onMessage = fn; } },
      sendMessage: (msg) => { sent.push(msg); return Promise.resolve({ ok: true }); },
    },
  };
  const URLStub = {
    createObjectURL: () => `blob:offscreen/${++blobSeq}`,
    revokeObjectURL: (u) => revoked.push(u),
  };
  const fetchStub = async () => ({
    ok: true,
    arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
  });

  const zipLib = loadZipLib();
  const capturedZips = [];
  const body = offSrc.replace(/^import\s+[\s\S]*?;\s*$/gm, "");
  const ctx = {
    chrome,
    URL: URLStub,
    Blob: class FakeBlob { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } },
    fetch: fetchStub,
    buildZipParts: (entries) => {
      capturedZips.push(entries.map((e) => e.name));
      return zipLib.buildZipParts(entries);
    },
    createGif: () => ({ addFrame() {}, finish() { return new Uint8Array(); } }),
    console, setTimeout, clearTimeout, Date, Math, Map, Set, Number, Error, Promise, Uint8Array, Array,
  };
  vm.createContext(ctx);
  vm.runInContext(body, ctx);

  return {
    sent,
    revoked,
    capturedZips,
    sanitizeSegment: ctx.sanitizeSegment,
    dispatch: (msg) => {
      let resp;
      onMessage(msg, {}, (r) => { resp = r; });
      return resp;
    },
  };
}

let fail = 0;
function check(name, cond, detail = "") {
  if (!cond) fail = 1;
  console.log((cond ? "PASS  " : "FAIL  ") + name + (detail ? ` (${detail})` : ""));
}

(async () => {
  // 1. offscreenProgress must not overwrite paused or stopping status
  {
    const bg = loadBackground();
    await flush();
    await bg.dispatchMessage({
      type: "startJob",
      username: "alice",
      items: [{ id: "1", code: "abc", username: "alice", files: [{ url: "https://cdn/1.jpg", isVideo: false, index: 1 }] }],
    });
    const taskId = bg.local.store.tasks[0].id;

    await bg.dispatchMessage({ type: "controlJob", taskId, action: "pause" });
    await flush();
    await bg.dispatchMessage({ type: "offscreenProgress", taskId, done: 1, total: 5, failed: 0 });
    await flush();
    check("paused status survives late offscreenProgress", bg.local.store.tasks[0].status === "paused", `status=${bg.local.store.tasks[0].status}`);

    await bg.dispatchMessage({ type: "controlJob", taskId, action: "stop" });
    await flush();
    await bg.dispatchMessage({ type: "offscreenProgress", taskId, done: 2, total: 5, failed: 0 });
    await flush();
    check("stopping status survives late offscreenProgress", bg.local.store.tasks[0].status === "stopping", `status=${bg.local.store.tasks[0].status}`);
  }

  // 2. Blob URLs are revoked on chrome.downloads.onChanged complete / interrupted, with saveAs:true
  {
    const bg = loadBackground();
    await flush();
    bg.dispatchMessage({
      type: "offscreenComplete",
      taskId: "t1",
      zips: [
        { url: "blob:chrome-extension://x/1", filename: "a.zip" },
        { url: "blob:chrome-extension://x/2", filename: "b.zip" },
      ],
      stopped: false,
      failed: 0,
    });
    await flush();
    // Multi-part ZIPs wait for part 1 Save-As before prompting part 2
    check("multi-part ZIP prompts part 1 first with saveAs:true", bg.downloadCalls.length === 1 && bg.downloadCalls[0].saveAs === true);
    check("in-progress download keeps blob URL alive until done", bg.sentMessages.filter((m) => m.type === "offscreenRevoke").length === 0);

    bg.emitDownloadChanged({ id: 1, state: { current: "complete" } });
    await flush();
    check("completing part 1 opens part 2 Save-As", bg.downloadCalls.length === 2 && bg.downloadCalls[1].filename === "b.zip");

    bg.emitDownloadChanged({ id: 2, state: { current: "interrupted" } });
    await flush();
    const revokedUrls = bg.sentMessages.filter((m) => m.type === "offscreenRevoke").flatMap((m) => m.urls);
    check(
      "blob URLs revoked when downloads complete or interrupt",
      revokedUrls.includes("blob:chrome-extension://x/1") && revokedUrls.includes("blob:chrome-extension://x/2"),
      JSON.stringify(revokedUrls)
    );
  }

  // 3. Fast download completing before onChanged is still revoked via search()
  {
    const bg = loadBackground({
      downloadImpl: async (opts, dlStates) => {
        dlStates.set(99, { id: 99, state: "complete", ...opts });
        return 99;
      },
    });
    await flush();
    await bg.dispatchMessage({
      type: "offscreenComplete",
      taskId: "t2",
      zips: [{ url: "blob:chrome-extension://x/fast", filename: "fast.jpg" }],
      stopped: false,
      failed: 0,
    });
    await flush();
    const revokedUrls = bg.sentMessages.filter((m) => m.type === "offscreenRevoke").flatMap((m) => m.urls);
    check("already-complete download revokes immediately via search()", revokedUrls.includes("blob:chrome-extension://x/fast"));
  }

  // 4. Failed chrome.downloads.download revokes blob URL immediately
  {
    const bg = loadBackground({
      downloadImpl: async () => { throw new Error("disk full"); },
    });
    await flush();
    await bg.dispatchMessage({
      type: "offscreenComplete",
      taskId: "t3",
      zips: [{ url: "blob:chrome-extension://x/err", filename: "err.zip" }],
      stopped: false,
      failed: 0,
    });
    await flush();
    const revokedUrls = bg.sentMessages.filter((m) => m.type === "offscreenRevoke").flatMap((m) => m.urls);
    check("failed download revokes blob URL immediately", revokedUrls.includes("blob:chrome-extension://x/err"));
  }

  // 5. Rehydration reaps blobs that finished while SW was suspended
  {
    const bg = loadBackground({
      hasOffscreen: true,
      initialSession: { pendingBlobs: [[77, "blob:chrome-extension://x/slept"]] },
      searchImpl: async (id) => (id === 77 ? [{ id: 77, state: "complete" }] : []),
    });
    await flush();
    const revokedUrls = bg.sentMessages.filter((m) => m.type === "offscreenRevoke").flatMap((m) => m.urls);
    check("rehydration reaps blob URLs completed during SW suspension", revokedUrls.includes("blob:chrome-extension://x/slept"));
  }

  // 6. offscreen.js handles offscreenRevoke, preserves Unicode names, and uses bare filenames for Save-As
  {
    const off = loadOffscreen();
    const ack = off.dispatch({ type: "offscreenRevoke", urls: ["blob:a", "blob:b"] });
    check("offscreenRevoke calls URL.revokeObjectURL and acks", ack?.ack === true && off.revoked.length === 2);

    check("sanitizeSegment preserves CJK", off.sanitizeSegment("旅遊 2026") === "旅遊 2026");
    check("sanitizeSegment preserves Japanese/Korean/Thai", off.sanitizeSegment("東京・사진・รูป") === "東京・사진・รูป");
    check("sanitizeSegment strips illegal OS chars & ..", off.sanitizeSegment('a/b:c*d?..e') === "a_b_c_d_.e", off.sanitizeSegment('a/b:c*d?..e'));
    check("sanitizeSegment guards Windows reserved names", off.sanitizeSegment("CON") === "_CON");
    check("sanitizeSegment falls back on empty/dots/underscores", off.sanitizeSegment("...") === "instagram" && off.sanitizeSegment("///") === "instagram");

    off.dispatch({
      type: "offscreenDownload",
      taskId: "u1",
      username: "日本旅遊",
      items: [
        { id: "1", code: "C1", username: "alice", files: [{ url: "https://cdn/1.jpg", isVideo: false, index: 1 }] },
        { id: "2", code: "C2", username: "alice", files: [{ url: "https://cdn/2.jpg", isVideo: false, index: 1 }] },
      ],
      options: { concurrency: 2, zipChunk: 1000 },
    });
    await flush();
    const done = off.sent.find((m) => m.type === "offscreenComplete");
    check(
      "ZIP filename keeps Chinese name as bare filename for Save-As",
      done?.zips?.[0]?.filename === "日本旅遊.zip",
      done?.zips?.[0]?.filename
    );

    // Duplicate items inside the same batch must get unique filenames in the ZIP
    off.dispatch({
      type: "offscreenDownload",
      taskId: "u2",
      username: "dup",
      items: [
        { id: "1", code: "SAME", username: "alice", files: [{ url: "https://cdn/1.jpg", isVideo: false, index: 1 }] },
        { id: "1", code: "SAME", username: "alice", files: [{ url: "https://cdn/1.jpg", isVideo: false, index: 1 }] },
      ],
      options: { concurrency: 1, zipChunk: 1000 },
    });
    await flush();
    const names = off.capturedZips[1] || [];
    check(
      "duplicate ZIP entry names are deduplicated",
      names.length === 2 && names[0] === "alice_SAME.jpg" && names[1] === "alice_SAME_2.jpg",
      JSON.stringify(names)
    );
  }

  // 7. clearTasks keeps active tasks and removes only done/stopped history
  {
    const bg = loadBackground({
      initialLocal: {
        tasks: [
          { id: "r1", username: "a", status: "running", done: 1, total: 5, posts: 5, createdAt: 1 },
          { id: "p1", username: "b", status: "paused", done: 2, total: 5, posts: 5, createdAt: 2 },
          { id: "d1", username: "c", status: "done", done: 5, total: 5, posts: 5, createdAt: 3 },
          { id: "s1", username: "d", status: "stopped", done: 1, total: 5, posts: 5, createdAt: 4 },
        ],
      },
    });
    await flush();
    await bg.dispatchMessage({ type: "clearTasks" });
    await flush();
    const ids = (bg.local.store.tasks || []).map((t) => t.id).sort();
    check("clearTasks retains running/paused and drops done/stopped", ids.join(",") === "p1,r1", ids.join(","));
  }

  // 8. lib/zip.js buildZipParts matches buildZip byte-for-byte and enforces ZIP32 limits
  {
    const { buildZipParts, buildZip } = loadZipLib();
    const sample = [
      { name: "hello.txt", data: new Uint8Array([104, 101, 108, 108, 111]) },
      { name: "中文.jpg", data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) },
    ];
    const parts = buildZipParts(sample);
    const flat = buildZip(sample);
    const totalFromParts = parts.reduce((n, p) => n + p.length, 0);
    const last = parts[parts.length - 1];
    const eocdOk = last[0] === 0x50 && last[1] === 0x4b && last[2] === 0x05 && last[3] === 0x06;
    check("buildZipParts length matches buildZip and has valid EOCD", totalFromParts === flat.length && eocdOk);

    let threw = false;
    try { buildZipParts({ length: 70000 }); } catch { threw = true; }
    check("buildZipParts throws on >65535 entries", threw);
  }

  // 9. lib/gif.js encodes valid GIF89a with header, dimensions, loop ext & trailer
  {
    const { createGif } = loadGifLib();
    const w = 8, h = 6;
    const gif = createGif(w, h);
    const f1 = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      f1[i * 4] = (i * 19) & 255;
      f1[i * 4 + 1] = (i * 43) & 255;
      f1[i * 4 + 2] = (i * 89) & 255;
      f1[i * 4 + 3] = 255;
    }
    const f2 = new Uint8Array(w * h * 4).fill(255);
    gif.addFrame(f1, 10);
    gif.addFrame(f2, 10);
    const out = gif.finish();
    const ascii = Buffer.from(out).toString("latin1");
    check("GIF starts with GIF89a header", ascii.startsWith("GIF89a"));
    check("GIF encodes logical screen dimensions", out[6] === w && out[7] === 0 && out[8] === h && out[9] === 0);
    check("GIF includes NETSCAPE2.0 loop extension and 0x3b trailer", ascii.includes("NETSCAPE2.0") && out[out.length - 1] === 0x3b);
  }

  // 10. content.js shortcodeToId + URL parsers (currentPostCode / currentProfile)
  {
    const shortcodeToId = loadShortcodeToId();
    check("shortcodeToId decodes base64 alphabet boundaries",
      shortcodeToId("A") === "0" &&
      shortcodeToId("B") === "1" &&
      shortcodeToId("BA") === "64" &&
      shortcodeToId("-") === "62" &&
      shortcodeToId("_") === "63"
    );
    check("shortcodeToId decodes 11-char IG shortcode", shortcodeToId("B_AAAAAAAAAA") === (1n * 64n ** 11n + 63n * 64n ** 10n).toString());
    check("shortcodeToId rejects invalid characters", shortcodeToId("abc$def") === null);

    const postCodeMatch = contentSrc.match(/function currentPostCode\([\s\S]*?\n  \}/);
    const profileMatch = contentSrc.match(/function currentProfile\([\s\S]*?\n  \}/);
    const urlCtx = { location: { pathname: "" }, Set };
    vm.createContext(urlCtx);
    vm.runInContext(postCodeMatch[0] + "\n" + profileMatch[0], urlCtx);
    const codeAt = (p) => { urlCtx.location.pathname = p; return urlCtx.currentPostCode(); };
    const profAt = (p) => { urlCtx.location.pathname = p; return urlCtx.currentProfile(); };

    check("currentPostCode matches /p/, /reel/, /reels/ and /<user>/p|reel/",
      codeAt("/p/Cx123/") === "Cx123" &&
      codeAt("/pyoapple/p/Cx123/") === "Cx123" &&
      codeAt("/reel/Dr456/") === "Dr456" &&
      codeAt("/pyoapple/reel/Dr456/") === "Dr456" &&
      codeAt("/reels/Dr456/") === "Dr456" &&
      codeAt("/reels/audio/999/") === null &&
      codeAt("/pyoapple/reels/") === null
    );
    check("currentProfile matches profile and its Reels/Tagged tabs only",
      profAt("/pyoapple/") === "pyoapple" &&
      profAt("/pyoapple/reels/") === "pyoapple" &&
      profAt("/pyoapple/tagged/") === "pyoapple" &&
      profAt("/reels/") === null &&
      profAt("/pyoapple/p/Cx123/") === null &&
      profAt("/pyoapple/saved/all-posts/") === null
    );
  }

  // 11. One-by-one mode (packZip: false): sequential native Save-As with bare filenames & blob revoke
  {
    const bg = loadBackground({ initialLocal: { packZip: false } });
    await flush();
    await bg.dispatchMessage({
      type: "startJob",
      username: "alice",
      items: [{ id: "1", code: "C1", username: "alice", files: [{ url: "https://cdn/1.jpg", isVideo: false, index: 1 }] }],
    });
    const dlMsg = bg.sentMessages.find((m) => m.type === "offscreenDownload");
    check("startJob forwards packZip=false", dlMsg?.options?.packZip === false);

    // offscreenFile waits for Save-As completion before resolving to offscreen
    let resolved = false;
    const p = bg.dispatchMessage({ type: "offscreenFile", taskId: "x", url: "blob:one/1", filename: "alice_C1.jpg" })
      .then((r) => { resolved = r; });
    await flush();
    check("offscreenFile waits for Save-As to settle and passes saveAs:true", resolved === false && bg.downloadCalls[0].saveAs === true && bg.downloadCalls[0].filename === "alice_C1.jpg");

    bg.emitDownloadChanged({ id: 1, state: { current: "complete" } });
    await p;
    await flush();
    const revokedUrls = bg.sentMessages.filter((m) => m.type === "offscreenRevoke").flatMap((m) => m.urls);
    check("offscreenFile resolves ok:true and revokes blob URL on complete", resolved?.ok === true && revokedUrls.includes("blob:one/1"));

    const off = loadOffscreen();
    off.dispatch({
      type: "offscreenDownload",
      taskId: "ind1",
      username: "alice",
      items: [
        { id: "1", code: "C1", username: "alice", files: [{ url: "https://cdn/1.jpg", isVideo: false, index: 1 }] },
        { id: "2", code: "C1", username: "alice", files: [{ url: "https://cdn/2.jpg", isVideo: false, index: 1 }] },
      ],
      options: { concurrency: 3, packZip: false },
    });
    await flush();
    const files = off.sent.filter((m) => m.type === "offscreenFile").map((m) => m.filename);
    const done = off.sent.find((m) => m.type === "offscreenComplete");
    check(
      "packZip=false sends deduplicated bare filenames sequentially without zipping",
      off.capturedZips.length === 0 &&
      done?.zips?.length === 0 &&
      files[0] === "alice_C1.jpg" &&
      files[1] === "alice_C1_2.jpg",
      JSON.stringify(files)
    );
  }

  // 12. Offscreen document auto-closes after idle grace period once all tasks & blobs finish
  {
    const bg = loadBackground({ hasOffscreen: true, useFakeTimers: true });
    await flush();
    await bg.dispatchMessage({
      type: "startJob",
      username: "idle_user",
      items: [{ id: "1", code: "I1", username: "idle_user", files: [{ url: "https://cdn/1.jpg", isVideo: false, index: 1 }] }],
    });
    const taskId = bg.local.store.tasks[0].id;
    check("no idle close scheduled while task is running", bg.pendingTimerCount === 0);

    await bg.dispatchMessage({
      type: "offscreenComplete",
      taskId,
      zips: [{ url: "blob:idle/1", filename: "idle_user.zip" }],
      stopped: false,
      failed: 0,
    });
    await flush();
    check("no idle close scheduled while blob download is still in progress", bg.pendingTimerCount === 0 && bg.offscreenCloses === 0);

    bg.emitDownloadChanged({ id: 1, state: { current: "complete" } });
    await flush();
    check("idle close scheduled once last blob completes", bg.pendingTimerCount === 1);

    await bg.fireTimers();
    await flush();
    check("offscreen document closes after idle timeout", bg.offscreenCloses === 1);
  }

  console.log(fail ? "\nFAIL" : "\nALL PASS");
  process.exit(fail);
})();
