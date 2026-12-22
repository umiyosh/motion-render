// The WebGL watch without a browser: Chromium's arguments, the page script on stand-in canvases, and
// what stops a film. tests/webgl-film.test.ts runs the same in Chromium.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page } from "playwright-core";
import {
  pageWebgl,
  rendererOf,
  softwareWebgl,
  watchWebgl,
  webglArgs,
  webglGuard,
  webglUsed,
} from "../skills/motion-render/scripts/webgl.ts";

const METAL = "ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)";
const SWIFT = "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  Reflect.deleteProperty(globalThis, "__webglState");
});

describe("how Chromium is told to draw WebGL", () => {
  it("uses Metal on a Mac, and software only when asked", () => {
    const soft = "--enable-unsafe-swiftshader";
    expect(webglArgs("darwin", false)).toEqual([soft, "--use-angle=metal"]);
    expect(webglArgs("darwin", true)).toEqual([soft]);
    expect(webglArgs("linux", false)).toEqual([soft]);
    expect(webglArgs("linux", true)).toEqual([soft, "--use-angle=swiftshader-webgl"]);
  });

  it("reads MOTION_RENDER_WEBGL, and refuses a value it does not know", () => {
    for (const [value, want] of [
      ["", false],
      ["software", true],
    ] as const) {
      vi.stubEnv("MOTION_RENDER_WEBGL", value);
      expect(softwareWebgl()).toBe(want);
    }
    vi.stubEnv("MOTION_RENDER_WEBGL", "cpu");
    expect(() => softwareWebgl()).toThrow(/must be "software"/);
  });

  it("tells the renderers apart by name", () => {
    expect(rendererOf(METAL)).toBe("metal");
    expect(rendererOf(SWIFT)).toBe("software");
    expect(rendererOf("ANGLE (Mesa, llvmpipe (LLVM 15.0.7, 256 bits), OpenGL 4.5)")).toBe(
      "software"
    );
    expect(rendererOf("ANGLE (NVIDIA, Vulkan 1.3.242 (NVIDIA GeForce RTX 3080))")).toBe("gpu");
    expect(rendererOf("")).toBe("unknown");
  });
});

describe("what stops a film", () => {
  const drawn = (...renderers: string[]) => ({ lost: false, renderers });

  it("is nothing in a film without WebGL, and nothing is said", () => {
    const say = vi.fn();
    webglGuard(false, say)(drawn(), "at 1s");
    expect(say).not.toHaveBeenCalled();
  });

  it("is nothing when every page draws alike: the renderer is said and recorded once", () => {
    const say = vi.fn();
    const look = webglGuard(false, say);
    for (let i = 0; i < 3; i++) look(drawn(METAL), "at 1s");
    look(drawn(""), "at 1s"); // a renderer without a name is no sign of another one
    expect(say.mock.calls.map(([l]) => String(l))).toEqual([
      `webgl: metal (${METAL})`,
      "webgl: unknown (the renderer has no name)",
    ]);
    expect(webglUsed().webgl).toContain("metal");
  });

  it("is a lost context", () => {
    const look = webglGuard(false, () => {});
    expect(() => look({ lost: true, renderers: [METAL] }, "at 12.3s")).toThrow(
      /lost its WebGL context \(at 12\.3s; ANGLE \(Apple/
    );
  });

  it("is said and recorded even when the very first picture is lost", () => {
    const say = vi.fn();
    const gpu = "ANGLE (NVIDIA, Vulkan 1.3.242 (NVIDIA GeForce RTX 3080))";
    expect(() => webglGuard(false, say)({ lost: true, renderers: [gpu] }, "at 0s")).toThrow(/lost/);
    expect(say).toHaveBeenCalledWith(`webgl: gpu (${gpu})`);
    expect(webglUsed().webgl).toContain("gpu");
  });

  it("is a page that draws in another way than the others", () => {
    const look = webglGuard(false, () => {});
    look(drawn(METAL), "at 1s");
    expect(() => look(drawn(SWIFT), "at 1.1s")).toThrow(
      /in different ways \(metal: .*; software: /
    );
    expect(() => look(drawn(METAL), "at 1.2s")).toThrow(/in different ways/); // and it stays stopped
  });

  it("is a GPU when software was asked for", () => {
    expect(() => webglGuard(true, () => {})(drawn(METAL), "at 1s")).toThrow(/is drawn by metal/);
    expect(() => webglGuard(true, () => {})(drawn(SWIFT), "at 1s")).not.toThrow();
  });
});

describe("the watch in the page", () => {
  class Gl {
    lost = false;
    getExtension = () => ({ UNMASKED_RENDERER_WEBGL: 1 });
    getParameter = () => METAL;
    isContextLost = () => this.lost;
  }
  // A canvas that, as a browser's, gives the same context every time.
  class Canvas extends EventTarget {
    gl = new Gl();
    flat = {};
    getContext(kind: string): unknown {
      if (kind === "none") return null;
      return kind === "2d" ? this.flat : this.gl;
    }
  }
  const start = () => {
    class Offscreen extends Canvas {}
    vi.stubGlobal("HTMLCanvasElement", class extends Canvas {});
    vi.stubGlobal("OffscreenCanvas", Offscreen);
    vi.stubGlobal("WebGLRenderingContext", Gl);
    vi.stubGlobal("WebGL2RenderingContext", Gl);
    watchWebgl();
    const Html: unknown = Reflect.get(globalThis, "HTMLCanvasElement");
    const make = (): Canvas => Reflect.construct(Html as typeof Canvas, []) as Canvas;
    return { make, state: (): unknown => Reflect.get(globalThis, "__webglState")() };
  };

  it("gives the film the contexts it asked for, and sees no WebGL in a 2D canvas", () => {
    const { make, state } = start();
    const c = make();
    expect(c.getContext("2d")).toBe(c.flat);
    expect(c.getContext("none")).toBeNull();
    expect(state()).toEqual({ lost: false, renderers: [] });
    expect(c.getContext("webgl2")).toBe(c.gl);
    expect(state()).toEqual({ lost: false, renderers: [METAL] });
  });

  it("sees a context that is lost now", () => {
    const { make, state } = start();
    const c = make();
    c.getContext("webgl");
    c.gl.lost = true;
    expect(state()).toMatchObject({ lost: true });
  });

  it("remembers a context that was lost and came back", () => {
    const { make, state } = start();
    const c = make();
    c.getContext("webgl");
    c.dispatchEvent(new Event("webglcontextlost"));
    expect(c.gl.lost).toBe(false);
    expect(state()).toMatchObject({ lost: true });
  });
});

describe("the state of a page", () => {
  const frame = (state: unknown) => ({ evaluate: () => Promise.resolve(state) });
  const read = (main: object, ...inner: object[]) => {
    const page = { frames: () => [main, ...inner], mainFrame: () => main };
    return pageWebgl(page as unknown as Page, (p) => p);
  };

  it("takes in the frames inside it, where the Motion player draws", async () => {
    expect(await read(frame(undefined), frame({ lost: true, renderers: [METAL] }))).toEqual({
      lost: true,
      renderers: [METAL],
    });
  });

  it("goes on without an inner frame that went away, but not without the page", async () => {
    const gone = { evaluate: () => Promise.reject(new Error("detached")) };
    expect(await read(frame({ lost: false, renderers: [] }), gone)).toEqual({
      lost: false,
      renderers: [],
    });
    await expect(read(gone)).rejects.toThrow("detached");
  });
});
