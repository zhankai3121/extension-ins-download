// Regression tests for interceptor.js story attribution.
//
// Stories were silently missed because the interceptor judged an item to be a
// story by its own `expiring_at` and read its owner from its own `user` — but
// several of Instagram's reel shapes put both on the reel and omit them from
// the items. The content script then found nothing in the index and fell back
// to web_profile_info, which Instagram answers with HTTP 429.
//
// Run: node test/interceptor.test.js
//
// The interceptor is a page-world IIFE, so it is loaded into a stubbed context
// and driven through the fetch patch exactly as a real response would be.

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = process.argv[2] || path.join(__dirname, "..", "my-ig-saver");
const src = fs.readFileSync(path.join(root, "interceptor.js"), "utf8");

const URL_ = "https://www.instagram.com/api/v1/feed/reels_media/";

function fakeRes(json) {
  const body = JSON.stringify(json);
  return { url: URL_, clone: () => ({ text: () => Promise.resolve(body) }) };
}

async function run(json) {
  const sent = [];
  const win = {
    _f: () => Promise.resolve(fakeRes(json)),
    get fetch() { return this._f; },
    set fetch(f) { this._f = f; },
    postMessage: (msg) => sent.push(msg),
  };
  const ctx = {
    window: win,
    document: { readyState: "complete", querySelectorAll: () => [], addEventListener: () => {} },
    XMLHttpRequest: function () {},
    setTimeout: () => {},
    console,
    location: { pathname: "/stories/someone/" },
  };
  ctx.XMLHttpRequest.prototype = { open() {}, send() {}, addEventListener() {} };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);

  await win.fetch(URL_);
  // the body is read in a detached promise chain; let it settle
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  return sent;
}

const img = (u) => ({ image_versions2: { candidates: [{ url: u, width: 1080 }] } });

const cases = [
  {
    name: "REST reels_media, expiring_at + user on every item",
    payload: { reels_media: [{ id: "7", user: { pk: 7, username: "alice" }, items: [
      { pk: "111", id: "111_7", taken_at: 100, expiring_at: 999, user: { pk: 7, username: "alice" }, ...img("https://cdn/a.jpg") },
    ] }] },
    expect: { count: 1, isStory: true, username: "alice", ownerId: "7" },
  },
  {
    name: "GraphQL reel: items carry NO user and NO expiring_at",
    payload: { data: { xdt_api__v1__feed__reels_media: { reels_media: [
      { id: "7", expiring_at: 999, user: { pk: 7, username: "alice" }, items: [
        { pk: "222", id: "222_7", taken_at: 200, ...img("https://cdn/b.jpg") },
      ] },
    ] } } },
    expect: { count: 1, isStory: true, username: "alice", ownerId: "7" },
  },
  {
    name: "reels_tray entry",
    payload: { tray: [{ id: "9", user: { pk: 9, username: "bob" }, items: [
      { pk: "333", id: "333_9", taken_at: 300, ...img("https://cdn/c.jpg") },
    ] }] },
    expect: { count: 1, isStory: true, username: "bob", ownerId: "9" },
  },
  {
    name: "ordinary profile feed must NOT be flagged as story",
    payload: { items: [
      { pk: "444", id: "444_7", code: "Cxx", taken_at: 400, user: { pk: 7, username: "alice" }, ...img("https://cdn/d.jpg") },
    ] },
    expect: { count: 1, isStory: false, username: "alice", ownerId: "7" },
  },
  {
    name: "clips/Reels tab must NOT be flagged as story",
    payload: { data: { xdt_api__v1__clips__home__connection_v2: { edges: [
      { node: { media: { pk: "555", id: "555_7", code: "Cyy", taken_at: 500, user: { pk: 7, username: "alice" },
        video_versions: [{ url: "https://cdn/e.mp4", width: 720 }] } } },
    ] } } },
    expect: { count: 1, isStory: false, username: "alice", ownerId: "7" },
  },
];

(async () => {
  let fail = 0;
  for (const c of cases) {
    const sent = await run(c.payload);
    const media = sent.find((m) => m.kind === "media");
    const users = sent.find((m) => m.kind === "users");
    const items = media ? media.items : [];
    const got = items[0] || {};
    const ok =
      items.length === c.expect.count &&
      got.isStory === c.expect.isStory &&
      got.username === c.expect.username &&
      got.ownerId === c.expect.ownerId;
    if (!ok) fail = 1;
    console.log(
      (ok ? "PASS  " : "FAIL  ") + c.name +
      `\n        items=${items.length} isStory=${got.isStory} username=${got.username} ownerId=${got.ownerId}` +
      `  users=${users ? JSON.stringify(users.users) : "-"}`
    );
  }
  // The username -> id map is what lets the content script skip web_profile_info.
  const sent = await run(cases[1].payload);
  const users = (sent.find((m) => m.kind === "users") || {}).users || [];
  const okUsers = users.length === 1 && users[0].username === "alice" && users[0].id === "7";
  if (!okUsers) fail = 1;
  console.log((okUsers ? "PASS  " : "FAIL  ") + "reel owner is reported as a username -> id pair");

  console.log(fail ? "\nFAIL" : "\nALL PASS");
  process.exit(fail);
})();
