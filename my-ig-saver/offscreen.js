// Offscreen document: has full DOM APIs (fetch, Blob, URL.createObjectURL,
// <video>, <canvas>). Downloads each media file, packs them into one or more
// ZIPs — or streams files one by one / transcodes video to GIF — and hands
// object URLs to the service worker.

import { buildZipParts } from "./lib/zip.js";
import { createGif } from "./lib/gif.js";

// taskId -> "running" | "paused" | "stopped"
const controls = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "offscreenDownload") {
    sendResponse({ ack: true }); // unblock background's retry loop immediately
    controls.set(msg.taskId, "running");
    run(msg).catch((e) => {
      chrome.runtime.sendMessage({ type: "offscreenError", taskId: msg.taskId, error: e.message });
    });
    return; // response already sent synchronously
  }
  if (msg.type === "offscreenGif") {
    sendResponse({ ack: true });
    controls.set(msg.taskId, "running");
    runGif(msg).catch((e) => {
      chrome.runtime.sendMessage({ type: "offscreenError", taskId: msg.taskId, error: e.message });
    });
    return;
  }
  if (msg.type === "offscreenControl") {
    if (msg.action === "pause") controls.set(msg.taskId, "paused");
    if (msg.action === "resume") controls.set(msg.taskId, "running");
    if (msg.action === "stop") controls.set(msg.taskId, "stopped");
    sendResponse({ ack: true }); // background retries until acked
  }
  if (msg.type === "offscreenRevoke") {
    for (const u of msg.urls || []) URL.revokeObjectURL(u);
    sendResponse({ ack: true });
  }
});

function extOf(url, isVideo) {
  const m = url.split("?")[0].match(/\.(jpg|jpeg|png|webp|mp4|mov)$/i);
  if (m) return m[1].toLowerCase();
  return isVideo ? "mp4" : "jpg";
}

function mimeOf(name) {
  const ext = name.split(".").pop().toLowerCase();
  return {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
    mp4: "video/mp4", mov: "video/quicktime",
  }[ext] || "application/octet-stream";
}

// Sanitize one path segment for chrome.downloads on Windows/macOS/Linux while
// preserving Unicode names (e.g. CJK/Thai/Vietnamese saved collections).
function sanitizeSegment(raw, fallback = "instagram") {
  let s = String(raw ?? "")
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]+/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!s || /^_+$/.test(s)) return fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = "_" + s;
  if (s.length > 80) s = s.slice(0, 80).replace(/[.\s]+$/, "") || fallback;
  return s;
}

function baseName(item) {
  const parts = [];
  parts.push(sanitizeSegment(item.username, "instagram"));
  if (item.takenAt) {
    const d = new Date(item.takenAt * 1000);
    const p = (n) => String(n).padStart(2, "0");
    parts.push(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
    parts.push(`${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`);
  }
  parts.push(sanitizeSegment(item.code || item.id, "media"));
  return parts.join("_");
}

function fileName(item, file) {
  let name = baseName(item);
  if (item.files.length > 1) name += "_" + String(file.index).padStart(2, "0");
  return name + "." + extOf(file.url, file.isVideo);
}

async function fetchBytes(url, retries) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { credentials: "omit" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function uniqueName(name, used) {
  if (!used.has(name)) { used.add(name); return name; }
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; ; n++) {
    const cand = `${stem}_${n}${ext}`;
    if (!used.has(cand)) { used.add(cand); return cand; }
  }
}

async function run({ taskId, username, items, options }) {
  const { concurrency = 3, zipChunk = 1000, packZip = true } = options || {};
  const retries = 2;

  // Flatten to a work list of individual files.
  const work = [];
  for (const item of items) {
    for (const file of item.files) work.push({ item, file });
  }
  const total = work.length;
  let done = 0;
  let failed = 0;
  let stopped = false;

  const zips = [];
  const safeUser = sanitizeSegment(username, "instagram");

  if (!packZip) {
    // One-by-one mode: save files sequentially through Chrome's native Save-As
    // dialog (bare filename, no subfolder prefix) so dialogs never stack and
    // Windows/Chrome naturally defaults each subsequent file to the last folder.
    const usedNames = new Set();
    for (let i = 0; i < work.length; i++) {
      while (controls.get(taskId) === "paused") await sleep(300);
      if (controls.get(taskId) === "stopped") { stopped = true; break; }

      const { item, file } = work[i];
      let url = null;
      try {
        const data = await fetchBytes(file.url, retries);
        const name = uniqueName(fileName(item, file), usedNames);
        url = URL.createObjectURL(new Blob([data], { type: mimeOf(name) }));
        const res = await chrome.runtime.sendMessage({
          type: "offscreenFile", taskId, url, filename: name,
        });
        url = null; // ownership transferred to background.js
        if (res && res.ok === false) failed++;
      } catch {
        if (url) URL.revokeObjectURL(url);
        failed++;
      }
      done++;
      chrome.runtime.sendMessage({ type: "offscreenProgress", taskId, done, total, failed });
    }
    if (controls.get(taskId) === "stopped") stopped = true;

    controls.delete(taskId);
    chrome.runtime.sendMessage({ type: "offscreenComplete", taskId, zips: [], stopped, failed });
    return;
  }

  // Fetch and zip one batch at a time so only one archive's worth of bytes is
  // in memory at once — zipChunk caps peak memory, not just ZIP size.
  // zipChunk = 0 means a single archive.
  const batchSize = zipChunk > 0 ? zipChunk : Math.max(1, total);
  const batches = [];
  for (let i = 0; i < total; i += batchSize) batches.push(work.slice(i, i + batchSize));

  for (let bi = 0; bi < batches.length; bi++) {
    if (stopped) break;
    const batch = batches[bi];
    const entries = []; // { name, data } — released after this batch's zip is built
    const usedNames = new Set();

    let cursor = 0;
    async function worker() {
      while (cursor < batch.length) {
        // honor pause/stop control before each file
        while (controls.get(taskId) === "paused") await sleep(300);
        if (controls.get(taskId) === "stopped") { stopped = true; return; }

        const i = cursor++;
        const { item, file } = batch[i];
        try {
          const data = await fetchBytes(file.url, retries);
          entries.push({ name: uniqueName(fileName(item, file), usedNames), data });
        } catch {
          failed++; // dropped after retries; surfaced via progress/complete
        }
        done++;
        if (done % 3 === 0 || done === total) {
          chrome.runtime.sendMessage({ type: "offscreenProgress", taskId, done, total, failed });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
    if (controls.get(taskId) === "stopped") stopped = true;

    if (!entries.length) continue;
    if (batches.length === 1 && entries.length === 1) {
      // single file -> download as-is, no archive. Set the MIME type explicitly,
      // otherwise Chrome guesses text/plain and renames the file to .txt.
      const e = entries[0];
      const url = URL.createObjectURL(new Blob([e.data], { type: mimeOf(e.name) }));
      zips.push({ url, filename: e.name });
    } else {
      const blob = new Blob(buildZipParts(entries), { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const suffix = batches.length > 1 ? `_part${bi + 1}` : "";
      zips.push({ url, filename: `${safeUser}${suffix}.zip` });
    }
  }

  controls.delete(taskId);
  chrome.runtime.sendMessage({ type: "offscreenComplete", taskId, zips, stopped, failed });
}

// ---------- video -> GIF ----------

// Resolve on `event`, reject on the element's own error or after `ms`. A media
// element that never fires (corrupt bytes, an unsupported codec) would
// otherwise hang the frame loop forever with the task stuck at "running".
function once(el, event, ms = 20000) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      el.removeEventListener(event, onOk);
      el.removeEventListener("error", onErr);
    };
    const onOk = () => { cleanup(); resolve(); };
    const onErr = () => { cleanup(); reject(new Error(`video error before ${event}`)); };
    const timer = setTimeout(() => { cleanup(); reject(new Error(`video ${event} timed out`)); }, ms);
    el.addEventListener(event, onOk);
    el.addEventListener("error", onErr);
  });
}

// Frames are pulled by seeking rather than by playing the video:
// requestVideoFrameCallback never fires in an offscreen document (nothing is
// ever presented), while `seeked` does.
async function runGif({ taskId, item, options }) {
  const { width = 480, fps = 10, maxSeconds = 10 } = options || {};
  const file = item.files.find((f) => f.isVideo) || item.files[0];
  if (!file) throw new Error("this post has no video");

  const bytes = await fetchBytes(file.url, 2);
  if (controls.get(taskId) === "stopped") {
    controls.delete(taskId);
    chrome.runtime.sendMessage({ type: "offscreenComplete", taskId, zips: [], stopped: true, failed: 0 });
    return;
  }
  // The CDN blocks cross-origin range requests from a <video>, so the bytes are
  // fetched first (host_permissions cover the CDN) and replayed from a blob.
  const src = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = src;
  document.body.appendChild(video);

  let stopped = false;
  try {
    await once(video, "loadedmetadata");
    // HAVE_CURRENT_DATA means the frame at t=0 is decoded and drawable, which
    // frame 0 relies on: it takes that frame as-is rather than seeking, because
    // assigning currentTime = 0 while already at 0 may fire no `seeked` at all.
    if (video.readyState < 2) await once(video, "loadeddata");

    const vw = video.videoWidth, vh = video.videoHeight;
    const duration = Math.min(video.duration || 0, maxSeconds);
    if (!vw || !vh) throw new Error("could not read the video dimensions");
    if (!isFinite(duration) || duration <= 0) throw new Error("could not read the video duration");

    const w = Math.max(2, Math.min(width, vw));
    const h = Math.max(2, Math.round((vh * w) / vw));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    const total = Math.max(1, Math.floor(duration * fps));
    const step = 1 / fps;
    // Browsers clamp delays under 2 centiseconds up to 10, which would play the
    // GIF far slower than the source; keep the requested rate above that floor.
    const delayCs = Math.max(2, Math.round(100 / fps));

    const gif = createGif(w, h);
    let frames = 0;
    let lastProgressAt = 0;
    chrome.runtime.sendMessage({ type: "offscreenProgress", taskId, done: 0, total, failed: 0 });

    for (let i = 0; i < total; i++) {
      while (controls.get(taskId) === "paused") await sleep(300);
      if (controls.get(taskId) === "stopped") { stopped = true; break; }

      if (i > 0) {
        video.currentTime = Math.min(i * step, Math.max(0, video.duration - 0.01));
        await once(video, "seeked");
      }
      ctx.drawImage(video, 0, 0, w, h);
      gif.addFrame(ctx.getImageData(0, 0, w, h).data, delayCs);
      frames++;
      const now = Date.now();
      if (frames === total || now - lastProgressAt >= 200) {
        lastProgressAt = now;
        chrome.runtime.sendMessage({ type: "offscreenProgress", taskId, done: frames, total, failed: 0 });
      }
    }

    // A stop before the first frame has nothing to save; anything past that is
    // still a valid, if shorter, GIF.
    const zips = [];
    if (frames) {
      const blob = new Blob([gif.finish()], { type: "image/gif" });
      zips.push({ url: URL.createObjectURL(blob), filename: `${baseName(item)}.gif` });
    }
    chrome.runtime.sendMessage({ type: "offscreenComplete", taskId, zips, stopped, failed: 0 });
  } finally {
    controls.delete(taskId);
    video.removeAttribute("src");
    video.load(); // drop the decoder's hold on the blob before revoking it
    video.remove();
    URL.revokeObjectURL(src);
  }
}
