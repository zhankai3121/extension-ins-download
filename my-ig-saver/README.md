# Downloader for Instagram

Original MV3 reimplementation of an Instagram media saver. Built from scratch —
no code copied from the reference extension in `../source` (that folder is only
for studying the feature set).

## What it does
- Captures media URLs from Instagram's own API/GraphQL responses and paginated
  endpoints (no scraping of rendered HTML, no third-party server).
- Profile pages: a gradient **Download all** button in the header pages through
  the account's timeline directly — no manual scrolling required.
- Saved collections: a **Download collection** button grabs the whole folder.
- Stories: **Download** (current story) and **Download all** buttons sit in the
  story header.
- Single posts / Reels / Feed / Grid: action-bar buttons and hover badges save
  individual posts, single carousel slides, or whole albums at highest quality.
- Videos and Reels: a **GIF** button converts the clip locally to an animated
  GIF (width / frame rate / max length in the popup settings).
- Single files save as-is; multi-file jobs can either pack into store-mode ZIPs
  (with auto-splitting) or save one by one — toggleable right next to Download
  all or in popup settings.
- Every download opens Chrome's native Save-As dialog (`saveAs: true`, bare
  filename) so you can choose any folder directly and subsequent saves default
  to that same folder.

## Architecture
| File | World | Role |
|------|-------|------|
| `interceptor.js` | MAIN | Patches `fetch`/`XHR`, harvests media nodes from JSON, `postMessage` to content |
| `content.js` | isolated | Indexes media, injects buttons, sends jobs |
| `background.js` | service worker | Task table, orchestration, `chrome.downloads` |
| `offscreen.js` | offscreen doc | Fetches bytes, builds ZIP, decodes video frames to GIF, `createObjectURL` |
| `lib/zip.js` | — | Dependency-free store-mode ZIP + CRC32 |
| `lib/gif.js` | — | Dependency-free GIF89a encoder (median cut + Floyd-Steinberg + LZW) |
| `popup.*` | — | Task progress + settings; `popup.js` swaps `[data-i18n]` text at load |
| `welcome.*` | — | First-run onboarding; `welcome.js` swaps `[data-i18n]` text at load |
| `_locales/*/messages.json` | — | All UI copy in `en`, `zh_TW`, `ja`, `ko`, `vi`, `th` |

## Load it
1. `chrome://extensions` → enable **Developer mode**.
2. **Load unpacked** → select this `my-ig-saver` folder.
3. Open an Instagram profile, post, Story, or saved collection while logged in,
   and click Download.

## Test
From the repo root, no dependencies:
- `node test/interceptor.test.js` — drives recorded Instagram response shapes
  through the interceptor and checks that story items are recognised and
  attributed while ordinary posts and Reels are not.
- `node test/i18n.test.js` — every key referenced in code exists in every
  locale, with no orphans and matching placeholder arity.
- `node test/lifecycle.test.js` — task status transitions, Blob URL revocation,
  Unicode filename sanitization, ZIP zero-copy assembly/dedup, GIF encoder
  output, and shortcode decoding.

## Known limitations
- Capture depends on Instagram's current JSON shape. If IG changes field names
  (`image_versions2`, `video_versions`, `carousel_media`), `interceptor.js`
  needs updating.
- Story Highlights are not supported yet.
- No auto-recovery after a browser restart (in-flight tasks are marked
  interrupted on startup).
- No license/Pro gating — fully free, no limits.
- ZIP is store-only (fine: media is already compressed) and follows the 32-bit
  ZIP format (keep ZIP split enabled for batches approaching 4 GiB or 65,535
  files).

## Changelog
- **v0.7.2** — post & Reel button injection fixes: support standalone `/p/` and
  `/reel/` pages and modals without `<article>`, handle `/<user>/p/` and
  `/<user>/reel/` URLs, self-heal buttons after React re-renders, upgrade
  action bars in place when carousel/video info arrives late, run all injectors
  on initial load, and keep the profile button across Reels/Tagged tabs.
- **v0.7.0** — flexible output & Save-As prompt: added a synced "Pack as ZIP"
  toggle (on-page next to Profile / Saved Download buttons and in popup settings)
  to choose between ZIP archiving and saving files one by one; every download
  now uses Chrome's native Save-As dialog (`saveAs: true` with a bare filename)
  and one-by-one jobs save sequentially so dialogs never stack.
- **v0.6.1** — reliability & UI polish: place post Download buttons after
  Instagram's share-count sibling instead of splitting the icon from its number;
  revoke offscreen Blob URLs once downloads finish; prevent late progress events
  from clobbering `paused`/`stopping` state; preserve Unicode (CJK/Thai/Vietnamese)
  saved-collection filenames; keep hidden overlay/toast from intercepting clicks;
  re-attach profile Download button across React header re-renders; zero-copy ZIP
  Blob assembly and batch filename deduplication; tighten `postMessage` origin
  checks and keep active tasks on Clear all.
- **v0.6.0** — six locales: `en`, `zh_TW`, `ja`, `ko`, `vi`, `th`. The popup is
  localized too (it was the last English-only surface), and Instagram's own
  aria-labels — which we match to place buttons — gained the same six languages,
  without which a localized UI would have shown no buttons at all. Those
  selector strings now live in one `IG_LABELS` block rather than five inline
  arrays. `test/i18n.test.js` guards the 113 keys across every locale.
- **v0.5.2** — stories actually get captured. The interceptor judged an item to
  be a story by its own `expiring_at` and read its owner from its own `user`,
  but several of IG's reel shapes put both on the reel and omit them from the
  items — so stories never entered the index and every download fell through to
  the throttled `web_profile_info`. Owner and reel context now travel down the
  walk, owners are reported as username→id pairs (no profile lookup needed), and
  the story path falls back through `/media/<pk>/info/`, a generic sweep of the
  reel response, and finally the rendered image. `test/interceptor.test.js`
  covers the shapes.
- **v0.5.1** — survive Instagram's rate limiting. Story downloads now wait for
  IG's own `reels_media` response instead of racing it into the heavily
  throttled `web_profile_info`; resolved user ids are cached per page session;
  429/503 retry with backoff (honouring `Retry-After`); a throttled page part-way
  through a profile or collection keeps what it already collected instead of
  discarding it.
- **v0.5.0** — localized to `en` / `zh_TW` via `_locales`: extension name and
  description come from the manifest, the welcome page and every in-page string
  from `chrome.i18n.getMessage`. Instagram's own aria-labels stay hard-coded —
  they are selectors, not copy. Store title now names the media types it saves.
- **v0.4.0** — video/Reels to animated GIF, encoded locally in the offscreen
  document (seek-per-frame → canvas → `lib/gif.js`); GIF width / fps / max
  length added to the popup settings.
- **v0.2** — auto-scroll scan (loads & captures every post on click; click again
  to stop early), pause/resume/stop per task (Stop still saves what was grabbed),
  fixed the offscreen startup race with an ack+retry handshake.
- **v0.1** — initial build.

## Legal
For personal use. Respect Instagram's Terms of Service and the rights of content
owners. Downloading others' media may be restricted; you are responsible for how
you use this.
