# game-pwa: home-screen install + offline play, never an old build

Three small files make a board game site installable on the iPhone home screen ("Add to Home Screen")
and playable vs the computer with no connection, **without ever showing an old build while online**.
$0, no build step, no dependencies. Pilots: [Battleship](https://timothyhadfield.github.io/battleship/),
[Checkers](https://timothyhadfield.github.io/checkers/).

| File | Goes to | What it does |
|---|---|---|
| `sw.js` | game root (next to `index.html`), **unchanged** | Network-first service worker. Cache = offline fallback only. |
| `pwa.js` | `js/pwa.js`, **unchanged** | Registers `sw.js`, checks for new deploys, shows "New version — tap to reload". |
| `manifest.webmanifest` | game root, **fill in** name/description | Home-screen name, icons, standalone window. |
| `tools/make-icons.mjs` | `tools/`, **unchanged** | Draws `apple-touch-icon.png` + `icons/*.png` from `icon.svg`. |
| `tools/pwa-check.mjs` | `tools/`, **unchanged** | The test: offline play + new deploys picked up (WebKit, iPhone size). |

## Why it can't serve a stale build

- **Network first, always.** Every request for the game's own files goes to the network, revalidated past the
  browser's HTTP cache (`cache: "no-cache"`; Pages answers a quick 304). The saved copy is used **only when the
  network fails** (airplane mode, no signal, server down) **or takes over 5 s** (a weak signal; then only the
  exact same URL is used, and for the next 30 s it waits only 0.4 s). Files imported with a `?v=` stamp that
  goes up when they change can't mix builds; **a plain `import "./x.js"` can**: just after an update, on a weak
  signal, an old saved `x.js` may run next to the new page until the next load. So stamp every import. Online
  you get exactly what Pages serves, and the worker even removes Pages' 10-minute HTTP-cache staleness.
- **A broken install changes nothing.** If the new build's install can't reach a file (network error), the
  install fails and the old worker keeps its complete offline copy.
- **Scoped to the game's folder.** Pages serves every game on one origin (`timothyhadfield.github.io/<repo>/`).
  The worker's scope is `/<repo>/`; anything outside it (Firestore, Google sign-in, the Firebase CDN, fonts,
  other games, the Hub) passes straight through and is **never cached**. Non-GET and Range requests pass through.
- **Keyed by build.** `pwa.js` registers `sw.js?v=<build>`; the cache is `pwa:/<repo>/:<build>`. A new build
  installs a new worker that takes over at once and deletes only this folder's older caches.
- **Open pages notice new deploys.** On load, on every return to the page, and when the connection comes back
  (at most once a minute), `pwa.js` sends a no-store `HEAD` for the page and compares `Last-Modified` with the
  page's own. **A newer date is only a hint**: GitHub's servers stamp one deploy 1-6 s apart. So the live page is
  then fetched and compared: another build number, or another text than the worker's saved copy, is a new build.
  If the date is over a minute later, the saved files are compared too, so a deploy with a forgotten build
  number still counts and one of notes or tests only does not. No date newer, no download. On a real new build:
  if the game says it's a safe moment, the page reloads itself once; otherwise a small
  **"New version — tap to reload"** pill appears at the top (× hides it until the next deploy).
- **Escape hatch:** add `?nosw` to any URL to bypass the worker for that request.
- **Games only.** Never put it on the Hub at `/`: its scope would cover every game folder.

## Add it to a game (about 10 minutes)

1. Copy `sw.js` to the game root, `pwa.js` to `js/`, `tools/make-icons.mjs` + `tools/pwa-check.mjs` to `tools/`.
2. Copy `manifest.webmanifest` to the root. Set `name`/`short_name` to the page's existing `<title>` and
   `description` to its meta description (Tim owns names: don't invent new ones). `background_color` /
   `theme_color` = the page's `theme-color`.
3. Icons: `node tools/make-icons.mjs` (keeps an existing `apple-touch-icon.png`; `--force` redraws;
   `--bg "#hex"` sets the solid background). It writes `icons/icon-192.png`, `icons/icon-512.png`,
   `icons/icon-maskable-512.png`. Check `.gitignore` doesn't hide `*.png`.
4. In `index.html` `<head>`, next to the existing `theme-color` / icon tags:
   ```html
   <link rel="manifest" href="manifest.webmanifest">
   <meta name="mobile-web-app-capable" content="yes">
   <meta name="apple-mobile-web-app-capable" content="yes">
   <meta name="apple-mobile-web-app-status-bar-style" content="black">
   <meta name="apple-mobile-web-app-title" content="<same as short_name>">
   ```
   and **just before** the game's main script (so `window.PWA` exists when the game starts). Keep `defer`
   if the main script is `type="module"` (Battleship); drop it if the main script is a plain `<script>`
   (Checkers), or the game runs before `pwa.js` does:
   ```html
   <script src="js/pwa.js?v=N" data-version="N" defer></script>
   ```
   `data-version` = the game's build number. Bump it with every release, like the other `?v=` tags
   (a forgotten bump is harmless: network-first still serves the new files; the bump just renames the cache).
5. Tell the kit when a reload is harmless. In the game's start-up code:
   ```js
   if (window.PWA) PWA.safeToReload = () => !online && !sheetOpen && !inputFocused && (gameOver || onQuietTab);
   ```
   Return `true` only when nothing would be lost: no online room, no open sheet/confirm box, no text field
   focused, no move animating or computer thinking, and either the game is over or the player is on a tab
   with no unsaved state (no running simulation either) while the game in progress is saved. When in doubt
   return `false` (the pill shows). The kit asks again right before reloading.
6. Offline play must not need the network: online code loads Firebase with a dynamic `import()` only when the
   player picks Online (the shared `_online` kit already does). The computer opponent's worker scripts are
   found automatically (the worker crawls the page, its scripts, `importScripts` and CSS `url()`s, and also
   saves everything the first visit loaded).
   **Files loaded later by script** (a solver `.wasm`, an opening book, puzzles fetched by a worker only
   when the computer first thinks, at a path built at run time) can't be found by the crawl: list them on
   the pwa.js tag, space- or comma-separated, relative to the page:
   ```html
   <script src="js/pwa.js?v=N" data-version="N" data-extra="js/solver.wasm data/book7x6.bin" defer></script>
   ```
   They're saved with the rest of the build at install (a missing one is skipped), still network-first online.
   No game code needed (Connect Four's old `postMessage({type:"pwa:cache"})` workaround can go).
7. Test: add `tests/pwa-check.json` (see the top of `tools/pwa-check.mjs`; Battleship's and Checkers' are
   examples) and run `node tools/pwa-check.mjs`. Watch it fail first on the game without the kit.
8. After the push: open the live page once, then in phone-view check `navigator.serviceWorker.controller`
   and that the page still loads with the connection off.

## API (`window.PWA`)
Tag attributes: `data-version` (build), `data-sw` (worker path, default `sw.js`), `data-extra` (later-loaded files).
`PWA.version` (data-version) · `PWA.kit` · `PWA.safeToReload = fn` · `PWA.check()` → Promise&lt;bool&gt; (force a
deploy check now) · `PWA.onUpdate(fn)` (called with `{build, lastModified}` when a deploy is found) ·
`PWA.reload()` · `PWA.status()` → Promise&lt;{kit, build, cache}|null&gt; (from the active worker).

## Tests
`npm test` runs `test/run.mjs`: a tiny fixture game (module imports, a Web Worker with `importScripts`, a CSS
`url()`, a CDN-only online path) served like GitHub Pages (`max-age=600`, `Last-Modified`, ETag/304), checked in
WebKit and Chromium at 393×659, plus `--no-kit` (the same fixture without the kit must fail: 3/18).
Checks: worker controls the page; the game says mid-game is not a safe moment; one cache named for folder + build holding only the game's own files;
offline reload and offline cold open draw the game; a move vs the computer is answered offline; with every reply
taking 30 s the game still opens from the offline copy (about 6 s); the next open
after a deploy shows the new build in one load; the old cache is deleted; a deploy seen mid-game shows the pill
and does not reload; the pill fits 393 px; tapping it loads the new build; at a safe point the page moves to the
new build by itself; no page errors and no request leaves localhost.
Offline in the test = the server drops every connection (WebKit's `setOffline` also blocks the worker's own
replies, which a real phone doesn't). The browser runs with an on-disk profile like a phone's, and the offline
cold open comes after 15 s with no page open (`--idle <ms>`), so the browser has stopped the idle worker and
must restart it; the cold open and weak-signal checks also require the worker (not the HTTP cache) to serve it.
`test/reload.mjs` (also in `npm test`, WebKit + Chromium): the page leaves (browser reload, going to another
page, the game's own `location.reload()`) while a deploy check is in flight and the next page is slow to
arrive; the check must be aborted at once, no check may start while the page is leaving, and no console error.

`test/deploy.mjs` (also in `npm test`, WebKit + Chromium): what counts as a new build. The same build stamped
1, 3 and 6 s later or redeployed 10 minutes later does nothing (safe moment, mid-game, no worker); a bumped
number, a changed page and a changed script with nothing bumped each reload once; uneven stamps never cause a
second reload or bring a closed pill back; a lost connection stays silent. `--pwa <old pwa.js>` shows it fail.

## Not verified
- The false update itself on a phone: the 1-6 s date spread was measured on Fitness and Fantasy, and is
  imitated here by a local server.
- A real iPhone's home-screen app (standalone window, status bar, how long iOS keeps the cache: Safari may
  evict a site's storage after ~7 days without a visit). Checked only in headless WebKit and Chromium.
- iOS keeps the home-screen app's storage apart from Safari's: the icon must be opened once online before it
  works offline.
- In the home-screen app, the "All games" link (`../`) leaves the game's scope, so iOS opens it in a Safari sheet.

## Changelog
- **1.5.0** (2026-12-30): no more false "New version". Until now a newer `Last-Modified` alone reloaded the page or
  showed the pill, and GitHub's servers date one deploy 1-6 s apart. `pwa.js` now confirms a real difference
  first (see "Open pages notice new deploys"); pill, words and API unchanged. New `test/deploy.mjs`: 1.4.0 passes
  10/22 in WebKit and Chromium, 1.5.0 22/22 in both. `sw.js`, `pwa-check.mjs`: version stamp only.
- **1.4.0** (2026-10-28): no more "Fetch API cannot load … due to access control checks" console errors
  when a page leaves (reload, navigation) while the deploy check is in flight. WebKit cuts that fetch as soon as
  a navigation starts and logs it, so games' "no console errors" UI tests failed at random (about 1 in 3 in
  King of Tokyo when the machine was busy). `pwa.js` now aborts its own fetches on `beforeunload`/`pagehide`
  (an abort logs nothing), starts no check while the page is leaving (for 3 s after `beforeunload`, in case the
  navigation is cancelled), and the reload helper aborts its page fetch instead of letting `location.reload()`
  cut it. New `test/reload.mjs`: on 1.3.0 WebKit 6/7 (3 console errors), Chromium 3/7; on 1.4.0 7/7 both.
  `sw.js`, `pwa-check.mjs`: version stamp only.
- **1.3.0** (2026-10-27): `data-extra` on the pwa.js tag lists files the game loads later by script; the
  worker saves them at install and pwa.js hands them over on the first visit. The crawl also picks up
  quoted `.wasm` / `.bin` paths. Fixture: the computer's worker now fetches `data/book.bin` from a run-time
  path during its first move; on 1.2.0 the offline move fails (16/18), on 1.3.0 18/18 (WebKit + Chromium).
  pwa-check serves `.wasm` as `application/wasm`.
- **1.2.0** (2026-10-27): pwa-check fix for "offline cold open" failing at random in WebKit. Cause: the
  check's in-memory browser profile, where WebKit drops cached files once the idle worker is stopped (a
  phone's storage is on disk; with an on-disk profile all files survive). The check now uses an on-disk temp
  profile, waits 15 s idle before the cold open, and requires the worker to serve it. `sw.js`/`pwa.js`:
  version stamp only.
- **1.1.0** (2026-10-27, after review, before any game went live): weak signal falls back to the exact saved
  copy after 5 s (then 0.4 s for 30 s); an install hit by a network error fails and keeps the old copy; a
  retired worker never re-creates an old cache; redirected page opens work; auto-reload re-asks
  `safeToReload` right before reloading. pwa-check: weak-signal step, `--shots`, `debug`.
- **1.0.0** (2026-10-27): first release. `sw.js` network-first with build-keyed offline cache and crawling
  precache; `pwa.js` register + Last-Modified deploy check + safe auto-reload / "New version" pill;
  manifest template; `make-icons.mjs`; `pwa-check.mjs` + fixture tests. Pilots: Battleship, Checkers.
