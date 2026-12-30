// Kit self-test: what counts as a new build. GitHub Pages' servers stamp one deploy with Last-Modified times
// 1-6 s apart, so a newer date alone must do nothing (up to 1.4.0 it reloaded the page or showed the pill);
// a real deploy must still be noticed, a forgotten build number included.
//   node test/deploy.mjs                 WebKit (iPhone size)
//   node test/deploy.mjs --engine chromium
//   --pwa <file>   test another pwa.js (an older one, to see it fail)
import http from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { homedir } from "node:os";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIX = join(KIT, "test", "fixture");
const argv = process.argv.slice(2);
const opt = (n, d) => argv.includes("--" + n) ? argv[argv.indexOf("--" + n) + 1] : d;
const ENGINE = opt("engine", "webkit");
const PWA = resolve(opt("pwa", join(KIT, "pwa.js")));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json" };
const FROM_KIT = { "sw.js": join(KIT, "sw.js"), "js/pwa.js": PWA, "manifest.webmanifest": join(KIT, "manifest.webmanifest") };

// The site, like GitHub Pages: one deploy time on every file, ETag = time + size, 304s
const T0 = Math.floor(Date.now() / 1000) * 1000 - 3600e3;
const site = { time: T0, headTime: 0, build: "1", page: "", engine: "", drop: false, oldPage: false };
let gets = [];
const server = http.createServer((req, res) => {
  let path = new URL(req.url, "http://x").pathname;
  const dir = path.split("/")[1];
  path = path.slice(dir.length + 2) || "index.html";
  if (req.method === "GET") gets.push(req.url);
  if (site.drop && req.method === "GET") return req.socket.destroy();
  const file = FROM_KIT[path] || resolve(FIX, path);
  if (!(FROM_KIT[path] || file.startsWith(FIX + sep)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  let buf = readFileSync(file), time = req.method === "HEAD" && site.headTime ? site.headTime : site.time;
  if (path === "index.html") {
    if (site.oldPage && /nosw/.test(req.url)) time = T0;       // a server that still has the old deploy
    else buf = Buffer.from(buf.toString().replace('data-version="1"', `data-version="${site.build}"`) + site.page);
  }
  if (path === "js/engine.js") buf = Buffer.from(buf + site.engine);
  const etag = `"${(time / 1000).toString(16)}-${buf.length.toString(16)}"`;
  const head = { "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Cache-Control": "max-age=600", "Last-Modified": new Date(time).toUTCString(), ETag: etag };
  if (req.headers["if-none-match"] === etag) { res.writeHead(304, head); return res.end(); }
  res.writeHead(200, { ...head, "Content-Length": buf.length });
  res.end(req.method === "HEAD" ? undefined : buf);
});

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`); };

async function main() {
  await new Promise(r => server.listen(0, r));
  const pw = createRequire(join(homedir(), ".claude", "tools", "package.json"))("playwright");
  const browser = await pw[ENGINE].launch();
  let n = 0;
  // A page open on deploy T0 with its offline copy complete; then `change` happens on the server and it checks.
  async function scene(name, { safe, change, sw = true, again }, test) {
    Object.assign(site, { time: T0, headTime: 0, build: "1", page: "", engine: "", drop: false, oldPage: false });
    const ctx = await browser.newContext({ viewport: { width: 393, height: 659 }, isMobile: true, hasTouch: true, serviceWorkers: sw ? "allow" : "block" });
    const page = await ctx.newPage();
    const errors = []; let loads = 0;
    // (the browser's own log line for the connection this test cuts isn't the kit's)
    page.on("console", m => { if (m.type() === "error" && !(site.drop && /Failed to load resource|connection was lost|access control/i.test(m.text()))) errors.push(m.text()); });
    page.on("pageerror", e => errors.push(String(e.message || e)));
    page.on("load", () => loads++);
    try {
      await page.goto(`http://localhost:${server.address().port}/s${++n}/`, { waitUntil: "load" });
      await sleep(2500);
      const ready = async () => { await page.evaluate(s => { window.PWA.safeToReload = () => s; window.__updates = []; window.PWA.onUpdate(u => window.__updates.push(u.lastModified)); }, safe); };
      await ready();
      loads = 0; gets = [];
      change();
      const answer = await page.evaluate(() => window.PWA.check()).catch(() => "reloaded");
      await sleep(safe ? 5000 : 1200);                       // room for a reload and the new page's own first check
      const now = async () => ({ answer, loads, gets: gets.slice(), errors: errors.slice(), pill: await page.locator(".pwa-pill").count() === 1,
        build: await page.evaluate(() => window.PWA.version), engine: await page.evaluate(() => window.__engineBuild || 0) });
      const s = await now();
      const brief = s => `answer ${s.answer}, loads ${s.loads}, pill ${s.pill}, build ${s.build}, downloads ${s.gets.length}`;
      const bad = test(s);
      check(name, !bad && errors.length === 0, brief(s) + (errors.length ? ", errors " + errors.slice(0, 2).join(" | ") : ""));
      if (again) await again(page, now);
    } finally { await ctx.close(); }
  }
  const quiet = s => s.answer !== false || s.loads || s.pill;
  try {
    for (const sec of [1, 6]) {
      await scene(`same build stamped ${sec} s later, safe moment: no reload`, { safe: true, change: () => { site.time += sec * 1000; } }, quiet);
      await scene(`same build stamped ${sec} s later, mid-game: no pill`, { safe: false, change: () => { site.time += sec * 1000; } }, quiet);
    }
    await scene("same build stamped 3 s later, no worker: nothing", { safe: true, sw: false, change: () => { site.time += 3000; } }, quiet);
    await scene("no newer date: no download at all", { safe: true, change: () => {} }, s => quiet(s) || s.gets.length);
    await scene("a deploy of notes only (10 min later, same files): nothing", { safe: true, change: () => { site.time += 600e3; } }, quiet);
    await scene("...and the next check downloads nothing again", { safe: false, change: () => { site.time += 600e3; },
      again: async (page) => { gets = []; site.headTime = site.time; const a = await page.evaluate(() => window.PWA.check()); check("   second check after it", a === false && gets.length === 0, gets.length + " downloads"); } }, quiet);

    const updated = v => s => s.loads !== 1 || s.pill || s.build !== v;
    await scene("new build (number bumped), safe moment: reloads once onto it", { safe: true, change: () => { site.time += 600e3; site.build = "2"; } }, updated("2"));
    await scene("new build only 20 s after the last: reloads once onto it", { safe: true, change: () => { site.time += 20e3; site.build = "2"; } }, updated("2"));
    await scene("new build, no worker: reloads once onto it", { safe: true, sw: false, change: () => { site.time += 600e3; site.build = "2"; } }, updated("2"));
    await scene("new build stamped unevenly (each answer 3 s apart): still one reload", { safe: true, change: () => { site.time += 600e3; site.headTime = site.time + 3000; site.build = "2"; } }, updated("2"));
    await scene("new page, number not bumped: reloads once", { safe: true, change: () => { site.time += 600e3; site.page = "<!-- new -->"; } }, updated("1"));
    await scene("new script, page and number unchanged: reloads once onto it", { safe: true, change: () => { site.time += 600e3; site.engine = "\nwindow.__engineBuild = 2;"; } },
      s => updated("1")(s) || s.engine !== 2);
    await scene("new script, page and number unchanged, no worker: reloads once", { safe: true, sw: false, change: () => { site.time += 600e3; site.engine = "\nwindow.__engineBuild = 2;"; } }, s => updated("1")(s));

    await scene("new build mid-game: the pill, no reload", { safe: false, change: () => { site.time += 600e3; site.build = "2"; },
      again: async (page) => {
        const words = await page.locator(".pwa-reload").textContent().catch(() => "");
        check("   its words are unchanged", words === "New version — tap to reload", words);
        await page.click(".pwa-close"); site.headTime = site.time + 4000;
        await page.evaluate(() => window.PWA.check()); await sleep(300);
        check("   closed with ×, it stays closed when another server stamps the same build 4 s later", await page.locator(".pwa-pill").count() === 0);
      } }, s => s.answer !== true || s.loads || !s.pill);
    await scene("connection lost right after the date answer: silent", { safe: true, change: () => { site.time += 600e3; site.build = "2"; site.drop = true; } },
      quiet);
    await scene("date from a new server, page from an old one: waits, then updates", { safe: false, change: () => { site.time += 600e3; site.build = "2"; site.oldPage = true; },
      again: async (page) => { site.oldPage = false; const a = await page.evaluate(() => window.PWA.check()); check("   next check finds the new build", a === true && await page.locator(".pwa-pill").count() === 1); } }, quiet);
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  const fails = results.filter(x => !x).length;
  console.log(`\n${results.length - fails}/${results.length} passed (${ENGINE}, what counts as a new build)`);
  process.exit(fails ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
