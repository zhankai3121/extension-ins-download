// Popup: renders the task list and persists settings.

// UI text lives in _locales/<locale>/messages.json. `__MSG_*__` substitution
// only works in the manifest and in CSS, so the static markup ships with the
// `en` copy and every [data-i18n] node is swapped here at load; the page still
// reads correctly if a key is missing or this script never runs.
const i18n = (key, ...subs) => chrome.i18n.getMessage(key, subs.map(String)) || key;

for (const el of document.querySelectorAll("[data-i18n]")) {
  const msg = chrome.i18n.getMessage(el.dataset.i18n);
  if (msg) el.textContent = msg;
}
document.documentElement.lang = chrome.i18n.getUILanguage();

const tasksEl = document.getElementById("tasks");
const emptyEl = document.getElementById("empty");
const secHead = document.getElementById("sec-head");

function statusClass(s) {
  if (s === "running") return "s-running";
  if (s === "paused") return "s-paused";
  if (s === "done") return "s-done";
  return "s-stopped";
}

// Same keys the in-page overlay uses, so both surfaces read identically.
const STATUS_TEXT = {
  running: "cStatusRunning", paused: "cStatusPaused", stopping: "cStatusStopping",
  done: "cStatusDone", stopped: "cStatusStopped",
};

function control(taskId, action) {
  chrome.runtime.sendMessage({ type: "controlJob", taskId, action });
}

function render(tasks) {
  tasks = (tasks || []).slice().sort((a, b) => b.createdAt - a.createdAt);
  tasksEl.innerHTML = "";
  const has = tasks.length > 0;
  emptyEl.hidden = has;
  secHead.hidden = !has;

  for (const t of tasks) {
    const pct = t.total ? Math.round((t.done / t.total) * 100) : 0;
    const card = document.createElement("div");
    card.className = "card";
    // "stopping" is intentionally excluded: background ignores control
    // actions in that state, so showing buttons would silently no-op.
    const controllable = t.status === "running" || t.status === "paused";
    // a GIF job counts frames, not files — same strings the in-page overlay uses
    const info = t.kind === "gif"
      ? i18n("cInfoFrames", t.done, t.total)
      : i18n("cInfoFiles", t.done, t.total, t.posts);
    card.innerHTML = `
      <div class="card-head">
        <span class="user">@${escape(t.username)}</span>
        <span class="status ${statusClass(t.status)}">${escape(i18n(STATUS_TEXT[t.status] || t.status))}</span>
      </div>
      <div class="bar"><div class="fill" style="width:${pct}%"></div></div>
      <div class="info">${escape(info)}${t.failed ? " · " + escape(i18n("pFailed", t.failed)) : ""}${t.error ? " · " + escape(t.error) : ""}</div>
      ${controllable ? `<div class="acts">
        ${t.status === "paused"
          ? `<button data-act="resume">${escape(i18n("pResume"))}</button>`
          : `<button data-act="pause">${escape(i18n("pPause"))}</button>`}
        <button class="stop" data-act="stop">${escape(i18n("pStopSave"))}</button>
      </div>` : ""}
    `;
    card.querySelectorAll("button[data-act]").forEach((b) =>
      b.addEventListener("click", () => control(t.id, b.dataset.act)));
    tasksEl.appendChild(card);
  }
}

function escape(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

async function load() {
  const { tasks } = await chrome.storage.local.get("tasks");
  render(tasks);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "tasksUpdated") load();
});

document.getElementById("clear").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "clearTasks" });
});

// settings — numeric <select>s plus the packZip checkbox
const SETTING_IDS = ["zipChunk", "concurrency", "gifWidth", "gifFps", "gifSeconds"];
const packZipEl = document.getElementById("packZip");
const packZipRow = document.getElementById("packZipRow");
const zipChunkEl = document.getElementById("zipChunk");
const zipChunkRow = document.getElementById("zipChunkRow");
packZipRow.title = i18n("cTipPackZip");

function applyPackZipUi(checked) {
  packZipEl.checked = checked;
  zipChunkEl.disabled = !checked;
  zipChunkRow.classList.toggle("disabled", !checked);
}

async function loadSettings() {
  const s = await chrome.storage.local.get([...SETTING_IDS, "packZip"]);
  applyPackZipUi(s.packZip !== false);
  packZipEl.addEventListener("change", () => {
    applyPackZipUi(packZipEl.checked);
    chrome.storage.local.set({ packZip: packZipEl.checked });
  });
  for (const id of SETTING_IDS) {
    const el = document.getElementById(id);
    if (s[id] != null) el.value = String(s[id]);
    el.addEventListener("change", () => chrome.storage.local.set({ [id]: Number(el.value) }));
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.packZip) applyPackZipUi(changes.packZip.newValue !== false);
});

loadSettings();
load();
