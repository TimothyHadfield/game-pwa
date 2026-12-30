/* game-pwa pwa.js 1.5.0: registers sw.js and keeps an open page on the newest build.
 * Copy UNCHANGED to the game's js/ folder and load it from index.html:
 *   <script src="js/pwa.js?v=13" data-version="13" defer></script>
 * data-version = the game's build number (bump it with the other ?v= tags). Optional data-sw="sw.js".
 * Optional data-extra="js/solver.wasm data/book.bin": files the game loads later by script (not linked
 * from the page or its scripts); they are saved for offline play too.
 *
 * Fresh build check: on load, on every return to the page and when the connection comes back
 * (at most once a minute), a no-store HEAD of the page compares the server's Last-Modified with
 * this page's own. A newer date is only a hint: GitHub's servers stamp one and the same deploy a few
 * seconds apart. So the live page (and, for a clearly later deploy, the game's files) is then compared
 * with what is running (see confirmNew), and only a real difference counts as a new build.
 * Then: if the game says it's a safe moment (PWA.safeToReload() returns true) the page reloads
 * itself once; otherwise a small "New version — tap to reload" pill appears at the top.
 *
 * API (window.PWA): version, kit, check() -> Promise<boolean>, safeToReload (set to a function),
 * onUpdate(fn), reload(), status() -> Promise<{kit, build, cache}|null>.
 */
(function () {
  "use strict";
  var KIT = "1.5.0";
  var me = document.currentScript;
  var build = (me && me.getAttribute("data-version")) || "0";
  var swPath = (me && me.getAttribute("data-sw")) || "sw.js";
  var extra = ((me && me.getAttribute("data-extra")) || "").split(/[\s,]+/).filter(Boolean);
  var pageUrl = function () { return location.href.split("#")[0]; };
  var base = Date.parse(document.lastModified);
  var SAME = 60000;                                 // dates closer than this can be one deploy (seen: 1-6 s apart)
  var seen = base;                                  // newest date whose content is known to be what is running
  var known = 0;                                    // date of the new build already found, 0 = none
  var lastCheck = 0, shownFor = 0, dismissed = 0, listeners = [], pill = null;
  var http = location.protocol === "https:" || location.protocol === "http:";
  // Leaving the page: the kit's own fetches still in flight are aborted first (WebKit logs a fetch the
  // navigation cuts off as a console error, "... due to access control checks"), and no new check starts.
  var flying = [], leftAt = 0, gone = false;
  function own(opts) {
    if (typeof AbortController !== "function") return { opts: opts, done: function () {} };
    var c = new AbortController();
    opts.signal = c.signal; flying.push(c);
    return { opts: opts, done: function () { var i = flying.indexOf(c); if (i >= 0) flying.splice(i, 1); } };
  }
  function abortAll() { flying.splice(0).forEach(function (c) { try { c.abort(); } catch (e) {} }); }
  function leaving() { return gone || Date.now() - leftAt < 3000; }

  var PWA = window.PWA = {
    kit: KIT, version: build, safeToReload: null,
    onUpdate: function (fn) { listeners.push(fn); },
    check: function () { return check(true); },
    reload: function () { reload(false); },
    status: status
  };

  function status() {
    if (!("serviceWorker" in navigator) || !navigator.serviceWorker.controller) return Promise.resolve(null);
    return new Promise(function (ok) {
      var ch = new MessageChannel();
      var t = setTimeout(function () { ok(null); }, 2000);
      ch.port1.onmessage = function (e) { clearTimeout(t); ok(e.data); };
      navigator.serviceWorker.controller.postMessage({ type: "pwa:version" }, [ch.port2]);
    });
  }

  // auto: a reload the kit started by itself; it re-asks the game right before reloading (a player may
  // have started something in the moment it took) and shows the pill instead if the answer changed.
  function reload(auto) {
    var f = own({ cache: "reload" });
    var once = false;
    var done = function () {
      if (once) return; once = true;
      if (auto === true && !safe()) { showPill(Date.now()); return; }
      abortAll();                                   // a fetch still running after 2.5 s: abort it, don't cut it
      location.reload();
    };
    var t = setTimeout(done, 2500);
    var upd = ("serviceWorker" in navigator) ? navigator.serviceWorker.getRegistration().then(function (r) { return r && r.update(); }) : Promise.resolve();
    var page = fetch(pageUrl(), f.opts).then(f.done, function (e) { f.done(); throw e; });
    Promise.all([upd, page]).catch(function () {}).then(function () { clearTimeout(t); done(); });
  }

  function safe() {
    try { return typeof PWA.safeToReload === "function" && PWA.safeToReload() === true; } catch (e) { return false; }
  }

  function showPill(stamp) {
    if (stamp <= dismissed) return;
    if (!pill) {
      pill = document.createElement("div");
      pill.className = "pwa-pill";
      pill.setAttribute("role", "status");
      pill.style.cssText = "position:fixed;left:50%;top:calc(8px + env(safe-area-inset-top,0px));transform:translateX(-50%);" +
        "z-index:2147483000;display:flex;align-items:center;gap:2px;max-width:calc(100vw - 32px);" +
        "background:#1d2230;color:#e8ecf4;border:1px solid #3a4256;border-radius:999px;" +
        "box-shadow:0 6px 20px rgba(0,0,0,.45);font:600 14px/1.2 system-ui,-apple-system,sans-serif";
      var go = document.createElement("button");
      go.type = "button"; go.className = "pwa-reload";
      go.textContent = "New version — tap to reload";
      go.style.cssText = "all:unset;cursor:pointer;padding:10px 6px 10px 16px;white-space:nowrap";
      go.addEventListener("click", function (e) { e.stopPropagation(); go.textContent = "Reloading…"; reload(false); });
      var x = document.createElement("button");
      x.type = "button"; x.className = "pwa-close"; x.setAttribute("aria-label", "Later");
      x.textContent = "×";
      x.style.cssText = "all:unset;cursor:pointer;padding:8px 14px 8px 8px;font-size:18px;opacity:.7";
      x.addEventListener("click", function (e) { e.stopPropagation(); dismissed = shownFor; pill.remove(); pill = null; });
      pill.appendChild(go); pill.appendChild(x);
    }
    shownFor = stamp;
    if (!pill.isConnected) document.body.appendChild(pill);
  }

  function found(stamp) {
    listeners.forEach(function (fn) { try { fn({ build: build, lastModified: stamp }); } catch (e) {} });
    var key = "pwa-auto:" + location.pathname;
    var tried = 0;
    try { tried = +sessionStorage.getItem(key) || 0; } catch (e) {}
    if (document.visibilityState === "visible" && safe() && !(Math.abs(tried - stamp) < SAME)) {
      try { sessionStorage.setItem(key, String(stamp)); } catch (e) {}
      reload(true);
    } else {
      showPill(stamp);
    }
  }

  function read(url) {                              // past every cache, and past the worker (so its copy stays as is)
    var f = own({ cache: "no-store" });
    return fetch(url + (url.indexOf("?") < 0 ? "?" : "&") + "nosw", f.opts).then(function (r) {
      return r.arrayBuffer().then(function (b) { f.done(); return { ok: r.ok, status: r.status, lm: date(r), b: b }; });
    }).catch(function (e) { f.done(); throw e; });
  }
  function date(r) { return Date.parse(r.headers.get("Last-Modified") || ""); }
  function equal(a, b) {
    if (a.byteLength !== b.byteLength) return false;
    a = new Uint8Array(a); b = new Uint8Array(b);
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // The server's date is newer: is the live build really another one than this page runs? Resolves to the
  // new build's date, or 0 for "the same" and for "can't tell yet" (then the next check asks again).
  //  1. another build number on the live page's pwa.js tag: new;
  //  2. another page than the worker's saved copy: new;
  //  3. dated over a minute later (a later deploy for sure): every saved file is compared too, which finds
  //     a deploy that forgot to bump the build number. All the same = only notes or tests were deployed.
  // The saved copy stands for what is running only if it isn't from a later deploy itself (another tab may
  // have refreshed it). With no such copy, a date over a minute later counts as new.
  function confirmNew() {
    return read(pageUrl()).then(function (live) {
      if (!live.ok || !(live.lm > seen)) return 0;              // a server that doesn't have the new files yet
      var tag = (new TextDecoder().decode(live.b).match(/<script\b[^>]*\bpwa\.js[^>]*>/) || [""])[0];
      var v = tag.match(/\bdata-version\s*=\s*["']([^"']*)["']/);
      if (v && v[1] !== build) return live.lm;
      var later = live.lm - seen > SAME;
      var settle = function (state) {                            // 1 new, 0 can't tell, -1 the same
        if (state < 0) seen = Math.max(seen, live.lm);
        return state > 0 ? live.lm : 0;
      };
      return savedCopy().then(function (cache) {
        if (!cache) return settle(later ? 1 : -1);
        return cache.match(pageUrl()).then(function (old) {
          if (!old || date(old) > seen + SAME) return later ? 1 : -1;
          return old.arrayBuffer().then(function (b) {
            if (!equal(b, live.b)) return 1;
            return later ? filesState(cache, live.lm) : -1;
          });
        }).then(settle);
      });
    });
  }
  function savedCopy() {
    if (!window.caches) return Promise.resolve(null);
    var name = "pwa:" + new URL("./", location.href).pathname + ":" + build;     // as sw.js names it
    return caches.has(name).then(function (yes) { return yes ? caches.open(name) : null; }).catch(function () { return null; });
  }
  function filesState(cache, liveDate) {
    var dir = new URL("./", location.href).pathname;
    return cache.keys().then(function (reqs) {
      return Promise.all(reqs.map(function (q) {
        var path = new URL(q.url).pathname;
        if (path === dir || path === location.pathname) return -1;                // the page itself
        return cache.match(q).then(function (old) {
          if (!old) return -1;
          if (date(old) > seen + SAME) return 1;
          return Promise.all([old.arrayBuffer(), read(q.url)]).then(function (r) {
            if (r[1].status === 404) return 1;
            if (!r[1].ok || r[1].lm < liveDate - SAME) return 0;
            return equal(r[0], r[1].b) ? -1 : 1;
          });
        }).catch(function () { return 0; });
      }));
    }).then(function (all) { return all.indexOf(1) >= 0 ? 1 : all.indexOf(0) >= 0 ? 0 : -1; });
  }

  function check(force) {
    if (!http || isNaN(base) || leaving()) return Promise.resolve(false);
    var now = Date.now();
    if (!force && now - lastCheck < 60000) return Promise.resolve(false);
    lastCheck = now;
    var f = own({ method: "HEAD", cache: "no-store" });
    return fetch(pageUrl(), f.opts).then(function (r) {
      f.done();
      var lm = date(r);
      if (!r.ok || !(lm > seen) || leaving()) return false;
      if (known && lm - known < SAME) { found(known); return true; }   // the build already found
      return confirmNew().then(function (stamp) {
        if (!stamp || leaving()) return false;
        known = stamp; found(stamp); return true;
      });
    }).catch(function () { f.done(); return false; });   // offline, or aborted because the page is leaving
  }

  function register() {
    if (!("serviceWorker" in navigator) || !http) return;
    var url = swPath + (swPath.indexOf("?") < 0 ? "?" : "&") + "v=" + encodeURIComponent(build);
    navigator.serviceWorker.register(url, { scope: "./", updateViaCache: "none" }).then(function () {
      return navigator.serviceWorker.ready;
    }).then(function (reg) {
      // first visit: the page loaded before the worker existed, so hand it everything already fetched
      var send = function () {
        var urls = [pageUrl()];
        try { performance.getEntriesByType("resource").forEach(function (e) { urls.push(e.name); }); } catch (e) {}
        // the game's later-loaded files (data-extra), in case this build's worker installed before they were listed
        extra.forEach(function (u) { try { urls.push(new URL(u, location.href).href); } catch (e) {} });
        if (reg.active) reg.active.postMessage({ type: "pwa:cache", urls: urls });
      };
      if (document.readyState === "complete") send(); else addEventListener("load", send);
    }).catch(function () {});
  }

  register();
  setTimeout(function () { check(true); }, 1500);
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") check(false); });
  addEventListener("online", function () { check(true); });
  // beforeunload: a navigation is starting (it may still be cancelled, so checks resume after 3 s);
  // pagehide: the page is going away (or into the back/forward cache), pageshow: it's back.
  addEventListener("beforeunload", function () { leftAt = Date.now(); abortAll(); });
  addEventListener("pagehide", function () { gone = true; abortAll(); });
  addEventListener("pageshow", function (e) { gone = false; leftAt = 0; if (e.persisted) check(true); });
})();
