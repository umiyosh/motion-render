// 映像（Motion のプレーヤー、または html の映像）を headless Chromium で開き、任意の時刻のコマを PNG で返す。
// ブラウザは playwright-core の版に対応する Chromium を使い、無ければ初回に自動で取得する。
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve, extname, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { chromium, type Browser, type Frame, type LaunchOptions, type Page } from "playwright-core";
import { errorMessage, field, isRecord, readJson } from "./json.ts";
import { parseBoxes, sceneKeys, type LayoutBox } from "./layout.ts";
import { limit } from "./limit.ts";
import { filmPage } from "./scenes.ts";
import { pageWebgl, softwareWebgl, watchWebgl, webglArgs, webglGuard } from "./webgl.ts";

const require = createRequire(import.meta.url);
const PLAYWRIGHT_CLI = join(dirname(require.resolve("playwright-core")), "cli.js");
const SNAPSHOT = fileURLToPath(new URL("snapshot.js", import.meta.url));
// A call into the film page takes well under a second. The page's code is not ours and can loop
// forever, and Playwright's evaluate never gives up on its own, so each call gets this limit.
const PAGE_MS = 60_000;

// Runs one call into the film page under the time limit, named for the error.
type Call = <T>(p: Promise<T>, what: string) => Promise<T>;

// Seconds as the error shows them: 0.3, not 0.30000000000000004.
const sec = (t: number) => String(+t.toFixed(3));

const KIND: Partial<Record<string, string>> = {
  ".css": "css",
  ".html": "html",
  ".js": "js",
  ".json": "json",
  ".txt": "text",
};
const MIME: Partial<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};
const REQUIRED = [
  "index.html",
  "artifact-type/app.js",
  "artifact-type/app.css",
  "cut.js",
  "modules/scenes.json",
];

// The film's code is untrusted: no network, nothing outside the film dir, and Chromium's own
// sandbox stays on (Playwright turns it off by default).
const LAUNCH: LaunchOptions = {
  chromiumSandbox: true,
  args: [
    "--font-render-hinting=none",
    "--force-color-profile=srgb",
    "--disable-lcd-text",
    "--host-resolver-rules=MAP * ~NOTFOUND",
    "--proxy-server=http://127.0.0.1:9",
    "--proxy-bypass-list=<-loopback>",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  ],
};

interface FilmData {
  title: string;
  script: string;
  modules: { name: string; kind: string | undefined; text: string }[];
  assets: { name: string; mime: string | undefined; base64: string }[];
}

// A scene of the film as the player laid it out: key = scene id, a0 = start (s), dur = length (s).
interface FilmPart {
  key: string;
  a0: number;
  dur: number;
}

interface FilmMeta {
  duration: number;
  parts: FilmPart[];
}

export interface Film {
  meta: FilmMeta;
  // `still`: the time of the MP4 frame the picture at t goes into (motion blur), t when omitted.
  frame(t: number, still?: number): Promise<Buffer>;
  // What paints on screen at t, for the layout check.
  inspect(t: number): Promise<LayoutBox[]>;
  warnings(): Promise<string[]>;
  close(): Promise<void>;
  // How many frame or inspect calls run at once: one per page.
  pages: number;
  // The scenes on the page when only some scene files were opened (FilmOptions.scenes), else null.
  only: string[] | null;
}

// The film as one page shows it.
type PageFilm = Omit<Film, "close" | "pages" | "only">;

export interface FilmOptions {
  pageMs?: number; // time limit of each call into a page
  pages?: number; // pages that draw at the same time
  scenes?: string[]; // html films: open only these files of film/scenes (scenes.ts)
}

// Pages that draw a film at the same time. Each page has its own browser and keeps about one core
// busy (capture speed grew in step with the pages up to 8), so one per two cores, at most 8, which
// leaves the rest to ffmpeg and whatever else runs. MOTION_RENDER_PAGES overrides it.
export function capturePages(): number {
  const env = process.env.MOTION_RENDER_PAGES;
  if (env === undefined || env === "")
    return Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2)));
  const n = Number(env);
  if (!Number.isInteger(n) || n < 1)
    throw new Error(`MOTION_RENDER_PAGES must be a whole number of 1 or more, got "${env}"`);
  return n;
}

declare global {
  interface Window {
    // The Motion player's hook. Its results come from the film's code, so they are read as unknown.
    __animation: {
      load(film: FilmData): unknown;
      frame(t: number, opts: { scale: number }): unknown;
      // Lays the film frame's DOM out at t without drawing a picture (the layout check).
      seek(t: number): unknown;
      consoleLog(): unknown;
    };
    // An html film's hook: the page lays itself out at time t and the runner screenshots it.
    __film: {
      load(): unknown;
      seek(t: number, frame?: number): unknown;
      // Optional: false while the page is still settling. Polled from Node, since a film page may
      // control its own timers.
      ready?(): unknown;
    };
    // Added by snapshot.js for the layout check.
    __layoutSnapshot(opts?: { backdrops: boolean }): unknown;
  }
}

// A film dir is a Motion film unless its film.json says {"kind": "html"}.
export function isHtmlFilm(dir: string): boolean {
  const f = join(dir, "film.json");
  return existsSync(f) && field(readJson(f), "kind") === "html";
}

export function checkFilmDir(dir: string): void {
  const need = isHtmlFilm(dir) ? ["index.html"] : REQUIRED;
  const missing = need.filter((f) => !existsSync(join(dir, f)));
  if (missing.length)
    throw new Error(
      `${dir} is not a film dir (missing: ${missing.join(", ")}). Run "motion-render prepare" first.`
    );
}

function readFilm(dir: string): FilmData {
  const ls = (d: string) => (existsSync(d) ? readdirSync(d) : []);
  return {
    title: "film",
    script: readFileSync(join(dir, "cut.js"), "utf8"),
    modules: ls(join(dir, "modules")).map((n) => ({
      name: n,
      kind: KIND[extname(n.replace(/~\d+$/, ""))],
      text: readFileSync(join(dir, "modules", n), "utf8"),
    })),
    assets: ls(join(dir, "assets")).map((n) => ({
      name: n,
      mime: MIME[extname(n).toLowerCase()],
      base64: readFileSync(join(dir, "assets", n)).toString("base64"),
    })),
  };
}

function parseMeta(meta: unknown): FilmMeta {
  const duration = field(meta, "duration");
  const parts = field(meta, "parts") ?? [];
  if (
    typeof duration !== "number" ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !Array.isArray(parts)
  ) {
    throw new Error("the film player returned no valid duration or scene list");
  }
  return {
    duration,
    parts: parts.map((p: unknown) => {
      const key = field(p, "key"),
        a0 = field(p, "a0"),
        dur = field(p, "dur");
      if (typeof key !== "string" || typeof a0 !== "number" || typeof dur !== "number")
        throw new Error("the film player returned a malformed scene");
      return { key, a0, dur };
    }),
  };
}

async function launch(): Promise<Browser> {
  const path = process.env.CHROMIUM_PATH;
  const opts: LaunchOptions = {
    ...LAUNCH,
    args: [...(LAUNCH.args ?? []), ...webglArgs(process.platform, softwareWebgl())],
    ...(path ? { executablePath: path } : {}),
  };
  try {
    return await chromium.launch(opts);
  } catch (e) {
    if (opts.executablePath || !/Executable doesn't exist/.test(errorMessage(e))) throw e;
    console.error(
      "motion-render: downloading Chromium for this playwright-core version (first run only)..."
    );
    const r = spawnSync(process.execPath, [PLAYWRIGHT_CLI, "install", "chromium"], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    if (r.status !== 0)
      throw new Error(
        "Chromium download failed. Set CHROMIUM_PATH to a local Chrome or Chromium instead."
      );
    return chromium.launch(opts);
  }
}

// Opens the film page with the network cut off: only files under the film dir and data:/blob: load.
async function openPage(browser: Browser, call: Call): Promise<Page> {
  const page = await call(browser.newPage({ viewport: { width: 1920, height: 1080 } }), "opening");
  await call(
    page.context().addInitScript(() => {
      for (const k of ["RTCPeerConnection", "webkitRTCPeerConnection"])
        Reflect.deleteProperty(globalThis, k);
    }),
    "setup"
  );
  await call(page.context().addInitScript(watchWebgl), "WebGL watch");
  let here: string | null = null;
  await call(
    page.context().route("**/*", (r) => {
      const u = r.request().url();
      if (!here && r.request().isNavigationRequest()) here = u.slice(0, u.lastIndexOf("/") + 1);
      return (here && u.startsWith(here)) || /^(data|blob):/.test(u) ? r.continue() : r.abort();
    }),
    "network cut-off"
  );
  return page;
}

// Closes a browser, but gives up after ms: a wedged Chromium must not keep the command from ending
// (#51). Playwright kills the browsers it launched when the process exits.
async function closeBrowser(b: Browser, ms: number): Promise<void> {
  try {
    await limit(b.close(), ms, "closing Chromium");
  } catch (e) {
    console.error(`motion-render: ${errorMessage(e)}; leaving it to be killed on exit`);
  }
}

// The Motion player lays the scene at t out as DOM in an iframe of its own (#film-root > #stage),
// the same frame for every scene. That is the player's inside, not a published API.
async function filmFrame(page: Page, call: Call): Promise<Frame | null> {
  for (const f of page.frames()) {
    if (f === page.mainFrame()) continue;
    const root = call(
      f.evaluate(() => !!document.querySelector("#film-root")),
      "film frame lookup"
    );
    // A frame that went away or never answered is not the film frame.
    if (await root.catch(() => false)) return f;
  }
  return null;
}

// What paints in the Motion film's frame at t, the scene's keys apart from the other scenes'
// (sceneKeys). Seeking lays the DOM out without drawing the picture frame() would (6 times faster).
// With no film frame the player has changed: `lost` warns, and the check sees nothing rather than
// stopping the build.
function motionInspect(page: Page, meta: FilmMeta, call: Call, lost: () => void) {
  let frame: Frame | null = null;
  const snapshot = (f: Frame, t: number) =>
    call(
      f.evaluate(() =>
        typeof window.__layoutSnapshot === "function"
          ? window.__layoutSnapshot({ backdrops: false })
          : null
      ),
      `layout snapshot at ${sec(t)}s`
    );
  return async (t: number): Promise<LayoutBox[]> => {
    await call(
      page.evaluate((tt) => window.__animation.seek(tt), t),
      `__animation.seek(${sec(t)})`
    );
    if (!frame || frame.isDetached()) frame = await filmFrame(page, call);
    if (!frame) {
      lost();
      return [];
    }
    let raw = await snapshot(frame, t);
    if (raw === null) {
      await call(frame.addScriptTag({ path: SNAPSHOT }), "snapshot.js");
      raw = await snapshot(frame, t);
    }
    return sceneKeys(parseBoxes(raw), meta.parts, t);
  };
}

async function motionFilm(
  page: Page,
  dir: string,
  call: Call,
  lost: () => void
): Promise<PageFilm> {
  await page.goto(pathToFileURL(resolve(dir, "index.html")).href + "#tools");
  await page.waitForFunction(() => typeof window.__animation === "object");
  const res = await call(
    page.evaluate((f) => window.__animation.load(f), readFilm(dir)),
    "__animation.load()"
  );
  const error = field(res, "error");
  if (error) {
    const msg = field(error, "message");
    throw new Error(
      "film failed to load: " + (typeof msg === "string" && msg ? msg : String(error))
    );
  }
  const meta = parseMeta(field(res, "meta"));
  return {
    meta,
    inspect: motionInspect(page, meta, call, lost),
    async frame(t) {
      const url = await call(
        page.evaluate((tt) => window.__animation.frame(tt, { scale: 1 }), t),
        `__animation.frame(${sec(t)})`
      );
      if (typeof url !== "string" || !url.includes(","))
        throw new Error(`the film player returned no frame at ${t}s`);
      return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
    },
    async warnings() {
      const log = await call(
        page.evaluate(() => window.__animation.consoleLog()),
        "__animation.consoleLog()"
      );
      if (!Array.isArray(log)) return [];
      return log
        .filter((l: unknown) => isRecord(l) && l.level !== "log")
        .map((l: unknown) => `${String(field(l, "level"))}: ${String(field(l, "text"))}`);
    },
  };
}

async function waitReady(page: Page, call: Call): Promise<void> {
  const deadline = Date.now() + 30_000;
  const ready = () =>
    call(
      page.evaluate(() => !window.__film.ready || window.__film.ready() !== false),
      "__film.ready()"
    );
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error("the film page did not become ready in 30s");
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function htmlFilm(page: Page, file: string, call: Call): Promise<PageFilm> {
  const log: string[] = [];
  page.on("console", (m) => {
    // Software WebGL notes every read of the canvas as a "GPU stall": the capture, not the film.
    if (/GL Driver Message .*Performance/.test(m.text())) return;
    if (m.type() === "warning" || m.type() === "error") log.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => log.push(`error: ${e.message}`));
  await page.goto(pathToFileURL(resolve(file)).href);
  await page.waitForFunction(() => typeof window.__film === "object");
  let meta: unknown;
  try {
    await waitReady(page, call);
    meta = await call(
      page.evaluate(() => window.__film.load()),
      "__film.load()"
    );
  } catch (e) {
    throw new Error("film failed to load: " + errorMessage(e));
  }
  let injected = false;
  // Chromium's own capture with its fast PNG settings: the same pixels (PNG is lossless) in about
  // half the time of Playwright's screenshot, whose PNG compression took most of each frame.
  const cdp = await call(page.context().newCDPSession(page), "capture session");
  const capture = async (): Promise<Buffer> => {
    const r: unknown = await cdp.send("Page.captureScreenshot", {
      format: "png",
      optimizeForSpeed: true,
    });
    const data = field(r, "data");
    if (typeof data !== "string") throw new Error("Chromium returned no picture");
    return Buffer.from(data, "base64");
  };
  const seek = async (t: number, still = t) => {
    await call(
      page.evaluate(([tt, ss]) => window.__film.seek(tt, ss), [t, still] as const),
      `__film.seek(${sec(t)})`
    );
    await waitReady(page, call);
  };
  return {
    meta: parseMeta(meta),
    async frame(t, still) {
      await seek(t, still);
      return call(capture(), `screenshot at ${sec(t)}s`);
    },
    async inspect(t) {
      await seek(t);
      if (!injected) await call(page.addScriptTag({ path: SNAPSHOT }), "snapshot.js");
      injected = true;
      return parseBoxes(
        await call(
          page.evaluate(() => window.__layoutSnapshot()),
          `layout snapshot at ${sec(t)}s`
        )
      );
    },
    warnings: () => Promise.resolve(log),
  };
}

// The same film, stopped when a page's WebGL is lost or drawn unlike the other pages'. It looks after
// every picture, and once more when the film is done (warnings): the news of a loss can come late.
function watched(f: PageFilm, look: (what: string) => Promise<void>): PageFilm {
  const then = async <T>(p: Promise<T>, what: string): Promise<T> => {
    const r = await p;
    await look(what);
    return r;
  };
  return {
    meta: f.meta,
    frame: (t, still) => then(f.frame(t, still), `at ${sec(t)}s`),
    inspect: (t) => then(f.inspect(t), `at ${sec(t)}s`),
    warnings: () => then(f.warnings(), "at the end"),
  };
}

// Runs each call on a free page, waiting for one when all are busy. A page seeks before it draws,
// so it must not take a second call before the first is done.
function onFreePage(films: PageFilm[]) {
  // The pool is this closure's own state; nothing outside sees it change.
  const free = [...films];
  const waiting: ((f: PageFilm) => void)[] = [];
  return async <T>(fn: (f: PageFilm) => Promise<T>): Promise<T> => {
    const f = free.pop() ?? (await new Promise<PageFilm>((ok) => waiting.push(ok)));
    try {
      return await fn(f);
    } finally {
      const next = waiting.shift();
      if (next) next(f);
      else free.push(f);
    }
  };
}

// Opens the film on `pages` pages and returns its meta and a way to grab frames as PNG. Each page
// gets its own browser: the pages of one browser draw one at a time (2 or 4 pages in one browser
// captured no faster than 1), while separate browsers draw side by side. Each call into a page
// fails after pageMs.
export async function openFilm(dir: string, opts: FilmOptions = {}): Promise<Film> {
  const { pageMs = PAGE_MS, pages = 1, scenes = [] } = opts;
  if (!Number.isInteger(pages) || pages < 1)
    throw new Error(`pages must be 1 or more, got ${pages}`);
  checkFilmDir(dir);
  const html = isHtmlFilm(dir);
  if (scenes.length && !html) throw new Error("only an html film has scene files");
  const entry = html ? filmPage(dir, scenes) : null;
  const browsers: Browser[] = [];
  const closeAll = () =>
    Promise.all(browsers.map((b) => closeBrowser(b, pageMs))).then(() => entry?.close());
  const call: Call = (p, what) => limit(p, pageMs, `the film page's ${what}`);
  // Once for the film, not once for each of its pages.
  let warned = false;
  const lost = () => {
    if (!warned)
      console.error(
        "motion-render: warning: the Motion player has no film frame (#film-root) to look into, so the layout check sees nothing. The player has changed: update motion-render."
      );
    warned = true;
  };
  const guard = webglGuard(softwareWebgl());
  const open = async (page: Page) => {
    const film = entry
      ? await htmlFilm(page, entry.file, call)
      : await motionFilm(page, dir, call, lost);
    return watched(film, async (what) => guard(await pageWebgl(page, call), what));
  };
  try {
    // The first launch may download Chromium, so the others wait for it.
    browsers.push(await launch());
    const more = await Promise.allSettled(Array.from({ length: pages - 1 }, () => launch()));
    for (const r of more) if (r.status === "fulfilled") browsers.push(r.value);
    const failed = more.find((r) => r.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    const films = await Promise.all(browsers.map(async (b) => open(await openPage(b, call))));
    const [first] = films;
    if (!first) throw new Error("no film page opened");
    const run = onFreePage(films);
    return {
      meta: first.meta,
      pages,
      only: entry?.ids ?? null,
      frame: (t, still) => run((f) => f.frame(t, still)),
      inspect: (t) => run((f) => f.inspect(t)),
      // Every page logs the same film, so the same warning comes once.
      warnings: async () => [
        ...new Set((await Promise.all(films.map((f) => f.warnings()))).flat()),
      ],
      close: closeAll,
    };
  } catch (e) {
    await closeAll();
    throw e;
  }
}
