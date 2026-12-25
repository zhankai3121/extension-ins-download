// Service worker: orchestrates download jobs.
// Heavy lifting (fetching bytes + zipping + object URLs) happens in the
// offscreen document, because service workers lack URL.createObjectURL.

const OFFSCREEN = "offscreen.html";

// In-memory task table, mirrored to storage so the popup can read it.
// The map dies whenever the service worker is suspended, so it is rehydrated
// from storage before any handler touches it (await tasksReady first).
const tasks = new Map();
// downloadId -> blob URL created in the offscreen document. Kept in session
// storage so we can still revoke the URL if the service worker suspends while
// Chrome is writing a large ZIP to disk.
const pendingBlobs = new Map();
// downloadId -> resolver waiting for a Save-As download to complete/cancel so
// one-by-one downloads open native Save-As dialogs sequentially without stacking.
const downloadWaiters = new Map();

async function savePendingBlobs() {
  try {
    await chrome.storage.session?.set({ pendingBlobs: [...pendingBlobs.entries()] });
  } catch {}
}

function revokeUrls(urls) {
  if (!urls.length) return;
  // Best-effort: if the offscreen doc is gone, its blob URLs are already freed.
  chrome.runtime.sendMessage({ type: "offscreenRevoke", urls }).catch(() => {});
}

async function trackBlob(dlId, url) {
  pendingBlobs.set(dlId, url);
  await savePendingBlobs();
}

async function releaseBlob(dlId) {
  const url = pendingBlobs.get(dlId);
  if (!url) return;
  pendingBlobs.delete(dlId);
  await savePendingBlobs();
  revokeUrls([url]);
  scheduleOffscreenClose();
}

const tasksReady = (async () => {
  // Must never reject: every message handler chains on this promise, and a
  // rejection would silently kill all of them for the worker's lifetime.
  try {
    const { tasks: saved } = await chrome.storage.local.get("tasks");
    for (const t of saved || []) tasks.set(t.id, t);
    // No offscreen document means no job can still be running (e.g. browser
    // restart): mark leftover active tasks so the popup doesn't show them
    // stuck at "running" forever.
    const has = await chrome.offscreen.hasDocument?.();
    if (has) {
      try {
        const { pendingBlobs: savedBlobs } = (await chrome.storage.session?.get("pendingBlobs")) || {};
        for (const [id, url] of savedBlobs || []) pendingBlobs.set(id, url);
      } catch {}
      // Reap any blob whose download already finished while the worker slept.
      for (const id of [...pendingBlobs.keys()]) {
        try {
          const [item] = await chrome.downloads.search({ id });
          if (!item || item.state === "complete" || item.state === "interrupted") {
            await releaseBlob(id);
          }
        } catch {}
      }
      scheduleOffscreenClose();
    } else {
      await savePendingBlobs(); // drop stale blob records from a dead offscreen doc
      let changed = false;
      for (const t of tasks.values()) {
        if (t.status === "running" || t.status === "paused" || t.status === "stopping") {
          t.status = "stopped";
          t.error = t.error || "interrupted";
          changed = true;
        }
      }
      if (changed) { await saveTasks(); notifyPopup(); }
    }
  } catch (e) {
    console.error("task rehydration failed", e);
  }
})();

chrome.downloads.onChanged.addListener((delta) => {
  const state = delta.state?.current;
  if (state === "complete" || state === "interrupted") {
    const waiter = downloadWaiters.get(delta.id);
    if (waiter) {
      downloadWaiters.delete(delta.id);
      waiter(state);
    }
    tasksReady.then(() => releaseBlob(delta.id));
  }
});

chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === "install") chrome.tabs.create({ url: "welcome.html" });
});

// Only one offscreen document may exist per extension; memoize the in-flight
// creation and closing so concurrent startJob / idle-close calls never race.
const OFFSCREEN_IDLE_MS = 30000;
let offscreenCreating = null;
let offscreenClosing = null;
let offscreenIdleTimer = null;

function hasActiveTasks() {
  for (const t of tasks.values()) {
    if (t.status === "running" || t.status === "paused" || t.status === "stopping") return true;
  }
  return false;
}

function clearOffscreenIdleTimer() {
  if (offscreenIdleTimer) {
    clearTimeout(offscreenIdleTimer);
    offscreenIdleTimer = null;
  }
}

function scheduleOffscreenClose() {
  clearOffscreenIdleTimer();
  if (hasActiveTasks() || pendingBlobs.size > 0 || offscreenCreating) return;
  offscreenIdleTimer = setTimeout(async () => {
    offscreenIdleTimer = null;
    if (hasActiveTasks() || pendingBlobs.size > 0 || offscreenCreating || offscreenClosing) return;
    try {
      if (!(await chrome.offscreen.hasDocument?.())) return;
      offscreenClosing = chrome.offscreen.closeDocument?.().catch(() => {}).finally(() => {
        offscreenClosing = null;
      });
      await offscreenClosing;
    } catch {}
  }, OFFSCREEN_IDLE_MS);
}

async function ensureOffscreen() {
  clearOffscreenIdleTimer();
  if (offscreenClosing) await offscreenClosing;
  if (await chrome.offscreen.hasDocument?.()) return;
  if (!offscreenCreating) {
    offscreenCreating = chrome.offscreen
      .createDocument({
        url: OFFSCREEN,
        reasons: ["BLOBS"],
        justification: "Fetch media bytes and assemble a ZIP for download.",
      })
      .finally(() => { offscreenCreating = null; });
  }
  await offscreenCreating;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Send to the offscreen doc with retry: right after createDocument the module
// may not have registered its message listener yet (the race we hit in v0.1).
// We retry until it acks.
async function sendToOffscreen(message) {
  for (let i = 0; i < 20; i++) {
    try {
      const res = await chrome.runtime.sendMessage(message);
      if (res && res.ack) return;
    } catch { /* no receiving end yet */ }
    await sleep(150);
  }
  throw new Error("offscreen document not responding");
}

// Serialize storage writes so rapid progress updates cannot settle out of order.
let saveChain = Promise.resolve();
function saveTasks() {
  const snapshot = [...tasks.values()];
  saveChain = saveChain.then(() => chrome.storage.local.set({ tasks: snapshot })).catch(() => {});
  return saveChain;
}

function notifyPopup() {
  chrome.runtime.sendMessage({ type: "tasksUpdated" }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "startJob") {
    startJob(msg).then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: e.message }));
    return true; // async
  }
  if (msg.type === "startGif") {
    startGif(msg).then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: e.message }));
    return true; // async
  }
  if (msg.type === "getTasks") {
    tasksReady.then(() => sendResponse({ tasks: [...tasks.values()] }));
    return true; // async
  }
  if (msg.type === "offscreenFile") {
    downloadBlobFile(msg.taskId, msg.url, msg.filename, true)
      .then((ok) => sendResponse({ ok }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true; // async
  }
  tasksReady.then(() => {
    if (msg.type === "offscreenProgress") {
      const t = tasks.get(msg.taskId);
      // Do not overwrite t.status: an in-flight progress message arriving after
      // pause/stop must not flip "paused" or "stopping" back to "running".
      if (t && (t.status === "running" || t.status === "paused" || t.status === "stopping")) {
        t.done = msg.done; t.total = msg.total; t.failed = msg.failed || 0;
        saveTasks().then(notifyPopup);
      }
    }
    if (msg.type === "offscreenComplete") {
      finishJob(msg);
    }
    if (msg.type === "offscreenError") {
      const t = tasks.get(msg.taskId);
      if (t) { t.status = "stopped"; t.error = msg.error; saveTasks().then(notifyPopup); }
      scheduleOffscreenClose();
    }
    if (msg.type === "clearTasks") {
      // Keep running/paused/stopping tasks so active background downloads don't
      // become unmanageable ghost jobs; only clear finished or stopped history.
      for (const [id, t] of tasks) {
        if (t.status === "done" || t.status === "stopped") tasks.delete(id);
      }
      saveTasks().then(notifyPopup);
    }
    if (msg.type === "controlJob") {
      // action: "pause" | "resume" | "stop"
      const t = tasks.get(msg.taskId);
      if (t && (t.status === "running" || t.status === "paused")) {
        if (msg.action === "pause") t.status = "paused";
        if (msg.action === "resume") t.status = "running";
        if (msg.action === "stop") t.status = "stopping";
        saveTasks().then(notifyPopup);
        // Same listener-registration race as offscreenDownload: retry until acked.
        sendToOffscreen({ type: "offscreenControl", taskId: msg.taskId, action: msg.action }).catch(() => {
          const t2 = tasks.get(msg.taskId);
          if (t2) { t2.error = "control command not delivered"; saveTasks().then(notifyPopup); }
        });
      }
    }
  });
});

const newTaskId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

async function startJob({ username, items }) {
  await tasksReady;
  const settings = await chrome.storage.local.get(["concurrency", "zipChunk", "packZip"]);
  const taskId = newTaskId();

  const fileCount = items.reduce((n, it) => n + it.files.length, 0);
  tasks.set(taskId, {
    id: taskId, username, status: "running",
    done: 0, total: fileCount, posts: items.length, failed: 0, error: null,
    createdAt: Date.now(),
  });
  await saveTasks();
  notifyPopup();

  try {
    await ensureOffscreen();
    await sendToOffscreen({
      type: "offscreenDownload",
      taskId, username, items,
      options: {
        concurrency: Number(settings.concurrency) || 3,
        zipChunk: settings.zipChunk == null ? 1000 : Number(settings.zipChunk),
        packZip: settings.packZip !== false,
      },
    });
  } catch (e) {
    const t = tasks.get(taskId);
    if (t) { t.status = "stopped"; t.error = e.message; saveTasks().then(notifyPopup); }
    throw e; // caller must see ok:false, not a false success
  }
}

// One video -> one GIF. Progress, control and completion all reuse the download
// job plumbing; `total` counts frames instead of files, which the popup labels
// off `kind`.
async function startGif({ username, item }) {
  await tasksReady;
  const s = await chrome.storage.local.get(["gifWidth", "gifFps", "gifSeconds"]);
  const taskId = newTaskId();

  tasks.set(taskId, {
    id: taskId, username, kind: "gif", status: "running",
    done: 0, total: 0, posts: 1, failed: 0, error: null,
    createdAt: Date.now(),
  });
  await saveTasks();
  notifyPopup();

  try {
    await ensureOffscreen();
    await sendToOffscreen({
      type: "offscreenGif",
      taskId, item,
      options: {
        width: Number(s.gifWidth) || 480,
        fps: Number(s.gifFps) || 10,
        maxSeconds: Number(s.gifSeconds) || 10,
      },
    });
  } catch (e) {
    const t = tasks.get(taskId);
    if (t) { t.status = "stopped"; t.error = e.message; saveTasks().then(notifyPopup); }
    throw e; // caller must see ok:false, not a false success
  }
}

async function downloadBlobFile(taskId, url, filename, waitForDone = false) {
  await tasksReady;
  try {
    const dlId = await chrome.downloads.download({ url, filename, saveAs: true });
    if (dlId == null) {
      revokeUrls([url]);
      return false;
    }
    await trackBlob(dlId, url);
    // A small blob can finish before trackBlob registers dlId; check now so
    // its URL isn't orphaned waiting for an onChanged event that already fired.
    const [item] = await chrome.downloads.search({ id: dlId });
    if (item && (item.state === "complete" || item.state === "interrupted")) {
      await releaseBlob(dlId);
      return item.state === "complete";
    }
    if (waitForDone) {
      const state = await new Promise((resolve) => { downloadWaiters.set(dlId, resolve); });
      return state === "complete";
    }
    return true;
  } catch (e) {
    revokeUrls([url]);
    const t = tasks.get(taskId);
    if (t) t.error = e.message;
    return false;
  }
}

async function finishJob({ taskId, zips, stopped, failed }) {
  // zips: [{ url, filename }]
  // Wait for each Save-As download when multiple parts exist so dialogs don't stack.
  const waitEach = zips.length > 1;
  for (const z of zips) {
    await downloadBlobFile(taskId, z.url, z.filename, waitEach);
  }
  const t = tasks.get(taskId);
  if (t) {
    t.status = stopped ? "stopped" : "done";
    t.failed = failed || 0;
    if (!stopped) t.done = t.total;
  }
  await saveTasks();
  notifyPopup();
  scheduleOffscreenClose();
}
