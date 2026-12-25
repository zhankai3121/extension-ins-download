// Cross-checks every i18n key referenced in code against every locale file.
//
// With six locales the failure mode is silent drift: a key added to `en` and
// forgotten elsewhere renders as the raw key name, and a key deleted from code
// lingers in five files. This catches both, plus the placeholder mistakes that
// only show up as a literal "$count$" on screen.
//
// Run: node test/i18n.test.js

const fs = require("fs");
const path = require("path");

const root = process.argv[2] || path.join(__dirname, "..", "my-ig-saver");
const read = (f) => fs.readFileSync(path.join(root, f));

// key -> how it is referenced, so a failure names the file to look in
const used = new Map();
const note = (key, where) => used.set(key, (used.get(key) || new Set()).add(where));

for (const f of ["content.js", "popup.js"]) {
  for (const m of read(f).toString().matchAll(/\bi18n\("([A-Za-z0-9_]+)"/g)) note(m[1], f);
}
for (const f of ["welcome.html", "popup.html"]) {
  for (const m of read(f).toString().matchAll(/data-i18n="([^"]+)"/g)) note(m[1], f);
}
for (const m of read("manifest.json").toString().matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
  note(m[1], "manifest.json");
}

// Highest substitution count any call site passes, to check against the
// message's own placeholder count.
const argc = new Map();
for (const f of ["content.js", "popup.js"]) {
  for (const m of read(f).toString().matchAll(/\bi18n\("([A-Za-z0-9_]+)"([^)]*)\)/g)) {
    const rest = m[2].trim();
    const n = rest ? rest.replace(/^,/, "").split(",").length : 0;
    argc.set(m[1], Math.max(argc.get(m[1]) || 0, n));
  }
}

const need = [...used.keys()];
console.log("keys referenced in code:", need.length);

let fail = 0;
for (const loc of fs.readdirSync(path.join(root, "_locales"))) {
  const buf = read(path.join("_locales", loc, "messages.json"));
  let msgs;
  try {
    msgs = JSON.parse(buf.toString("utf8"));
  } catch (err) {
    console.log(loc.padEnd(6), "| INVALID JSON:", err.message);
    fail = 1;
    continue;
  }
  const missing = need.filter((k) => !(k in msgs));
  const orphan = Object.keys(msgs).filter((k) => !used.has(k));
  const errs = [];

  // Chrome rejects a locale file with a BOM.
  if (buf[0] === 0xef) errs.push("BOM");

  for (const [k, v] of Object.entries(msgs)) {
    if (!/^[A-Za-z0-9_@]+$/.test(k)) errs.push(k + ":badName");
    if (typeof v.message !== "string" || !v.message) { errs.push(k + ":noMessage"); continue; }
    const inMsg = [...v.message.matchAll(/\$([A-Za-z0-9_]+)\$/g)].map((x) => x[1]);
    const declared = Object.keys(v.placeholders || {});
    for (const p of inMsg) if (!declared.includes(p)) errs.push(`${k}:undeclared(${p})`);
    for (const d of declared) if (!inMsg.includes(d)) errs.push(`${k}:unused(${d})`);
    for (const [dn, dv] of Object.entries(v.placeholders || {})) {
      if (!/^\$[1-9]$/.test(dv.content)) errs.push(`${k}:badContent(${dn}=${dv.content})`);
    }
    // every $1..$n the placeholders reference must actually be passed at the
    // call site, or the substitution silently renders empty
    const maxIdx = declared.reduce(
      (a, d) => Math.max(a, Number(v.placeholders[d].content.slice(1)) || 0), 0);
    if (argc.has(k) && argc.get(k) !== maxIdx) {
      errs.push(`${k}:argMismatch(code=${argc.get(k)},msg=${maxIdx})`);
    }
  }

  if (missing.length || orphan.length || errs.length) fail = 1;
  console.log(
    loc.padEnd(6),
    "keys=" + String(Object.keys(msgs).length).padEnd(4),
    "| missing:" + (missing.map((k) => `${k}(${[...used.get(k)].join("/")})`).join(",") || "-"),
    "| orphan:" + (orphan.join(",") || "-"),
    "| errs:" + (errs.join(",") || "-")
  );
}

console.log(fail ? "\nFAIL" : "\nALL PASS");
process.exit(fail);
