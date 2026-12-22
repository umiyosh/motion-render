// Watches the WebGL a film draws with. A page whose WebGL context is lost (the GPU process died, or
// memory ran out) goes on answering with blank or old pictures, and a page that came up on another
// renderer draws edges and light differently from the pages beside it: neither may end as a finished
// film. A film without WebGL is never stopped here.
import type { Page } from "playwright-core";
import { isRecord } from "./json.ts";

// How the film's WebGL is drawn: "metal" on a Mac's GPU, "gpu" on another GPU, "software" on the CPU.
export type Renderer = "metal" | "gpu" | "software" | "unknown";

// What one page has done with WebGL so far: the names of its renderers, and whether any context of
// its was ever lost.
export interface WebglState {
  lost: boolean;
  renderers: string[];
}

type Call = <T>(p: Promise<T>, what: string) => Promise<T>;
type Gl = WebGLRenderingContext | WebGL2RenderingContext;

declare global {
  interface Window {
    __webglState?: () => unknown;
  }
}

// MOTION_RENDER_WEBGL=software draws WebGL on the CPU, on every page. Anything else would be a typo.
export function softwareWebgl(): boolean {
  const env = process.env.MOTION_RENDER_WEBGL;
  if (env === undefined || env === "") return false;
  if (env !== "software")
    throw new Error(`MOTION_RENDER_WEBGL must be "software" or left out, got "${env}"`);
  return true;
}

// Chromium's arguments for how WebGL is drawn.
export function webglArgs(platform: string, software: boolean): string[] {
  return [
    // three.js films need WebGL, which machines without a GPU (CI, headless servers) only have in
    // software. Chromium's silent fallback to it is deprecated, because SwiftShader compiles the
    // page's shaders to machine code inside the GPU process: opt in, so WebGL keeps working there.
    // Only the film's own page runs, with no network and inside Chromium's sandbox (LAUNCH).
    "--enable-unsafe-swiftshader",
    // On a Mac, headless Chromium still draws WebGL in software unless told to use Metal: a three.js
    // film drew about 7 frames a second that way. Metal draws it on the GPU, inside the same
    // sandbox; Chromium falls back to software where Metal is missing.
    ...(platform === "darwin" && !software ? ["--use-angle=metal"] : []),
    ...(platform !== "darwin" && software ? ["--use-angle=swiftshader-webgl"] : []),
  ];
}

// Runs in the page before the film's own code. Contexts are held weakly: Chromium drops the oldest
// one when a page has too many, so keeping a film's cast-off contexts alive would break it.
export function watchWebgl(): void {
  const refs: WeakRef<Gl>[] = [];
  const seen = new WeakSet<object>();
  const names = new Set<string>();
  let lost = false;
  const watch = (canvas: EventTarget, gl: Gl) => {
    if (seen.has(gl)) return;
    seen.add(gl);
    refs.push(new WeakRef(gl));
    // three.js brings a lost context back by itself, so the loss is remembered, not only looked up.
    canvas.addEventListener("webglcontextlost", () => {
      lost = true;
    });
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    names.add(String((info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) ?? ""));
  };
  for (const proto of [HTMLCanvasElement.prototype, OffscreenCanvas.prototype]) {
    const get: unknown = Reflect.get(proto, "getContext");
    if (typeof get !== "function") continue;
    Reflect.set(proto, "getContext", function (this: EventTarget, ...args: unknown[]): unknown {
      const ctx: unknown = Reflect.apply(get, this, args);
      if (ctx instanceof WebGLRenderingContext || ctx instanceof WebGL2RenderingContext)
        watch(this, ctx);
      return ctx;
    });
  }
  Object.defineProperty(globalThis, "__webglState", {
    configurable: true,
    value: () => ({
      lost: lost || refs.some((r) => r.deref()?.isContextLost()),
      renderers: [...names],
    }),
  });
}

function parseState(v: unknown): WebglState {
  const names = isRecord(v) && Array.isArray(v.renderers) ? v.renderers : [];
  return {
    lost: isRecord(v) && v.lost === true,
    renderers: names.filter((n: unknown) => typeof n === "string"),
  };
}

// The state of the page and its frames (the Motion player draws in one of its own).
export async function pageWebgl(page: Page, call: Call): Promise<WebglState> {
  const states = await Promise.all(
    page.frames().map(async (f) => {
      const read = call(
        f.evaluate(() => window.__webglState?.()),
        "WebGL state"
      );
      // A frame inside the page may go away while it is asked; the page itself may not.
      return parseState(await (f === page.mainFrame() ? read : read.catch(() => null)));
    })
  );
  return {
    lost: states.some((s) => s.lost),
    renderers: [...new Set(states.flatMap((s) => s.renderers))],
  };
}

export function rendererOf(name: string): Renderer {
  if (!name) return "unknown";
  if (/swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)) return "software";
  return /metal/i.test(name) ? "metal" : "gpu";
}

// The renderers this command's films were drawn with, for its line in steps.jsonl.
const used = new Set<Renderer>();
export const webglUsed = (): { webgl?: string } =>
  used.size ? { webgl: [...used].sort().join("+") } : {};

// Judges what the pages of one film report, and says once how its WebGL is drawn. `software`: it was
// asked for with MOTION_RENDER_WEBGL.
export function webglGuard(
  software: boolean,
  say: (line: string) => void = (l) => console.error(l)
): (state: WebglState, what: string) => void {
  const names = new Map<Renderer, string>();
  return (state, what) => {
    // Named before anything stops the film: a failed command's log needs the renderer most.
    for (const name of state.renderers) {
      const kind = rendererOf(name);
      if (names.has(kind)) continue;
      names.set(kind, name);
      used.add(kind);
      say(`webgl: ${kind} (${name || "the renderer has no name"})`);
    }
    if (state.lost)
      throw new Error(
        `the film page lost its WebGL context (${what}; ${state.renderers.filter(Boolean).join("; ") || "renderer unknown"}): its pictures can be blank or old, so do not use what this command wrote. Close other heavy programs or lower MOTION_RENDER_PAGES, then run it again`
      );
    const other = [...names].find(([kind]) => kind !== "software");
    if (software && other)
      throw new Error(
        `MOTION_RENDER_WEBGL=software, but the film's WebGL is drawn by ${other[0]} (${other[1]})`
      );
    const known = [...names].filter(([kind]) => kind !== "unknown");
    if (known.length > 1)
      throw new Error(
        `the film's pages draw WebGL in different ways (${known.map(([k, n]) => `${k}: ${n}`).join("; ")}), so edges and light would change from frame to frame. Run it again; MOTION_RENDER_WEBGL=software in the environment draws every page on the CPU (much slower)`
      );
  };
}
