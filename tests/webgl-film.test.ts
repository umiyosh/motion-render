// A film that draws with WebGL, in Chromium: it passes as it is, its renderer is recorded, and it
// fails once its context is lost, even when the page brings the context back.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openFilm } from "../skills/motion-render/scripts/render.ts";
import { tempDir } from "./helpers.ts";

const CLI = join(import.meta.dirname, "..", "skills", "motion-render", "scripts", "cli.ts");

// One color that follows the time. From 1 s on the context is lost; with `back`, it is restored.
function film(back = false): string {
  const dir = join(tempDir("mr-webgl-"), "film");
  mkdirSync(dir);
  writeFileSync(join(dir, "film.json"), '{"kind":"html"}');
  writeFileSync(
    join(dir, "index.html"),
    `<!doctype html><canvas id="c" width="1920" height="1080"></canvas><script>
  var c = document.getElementById("c"), gl = c.getContext("webgl", { preserveDrawingBuffer: true });
  var ext = gl.getExtension("WEBGL_lose_context"), gone = false, waiting = false;
  c.addEventListener("webglcontextlost", function (e) { e.preventDefault(); if (${back}) setTimeout(function () { ext.restoreContext(); }); });
  c.addEventListener("webglcontextrestored", function () { waiting = false; });
  window.__film = {
    load: function () { return { duration: 2, parts: [] }; },
    ready: function () { return !waiting; },
    seek: function (t) {
      if (t >= 1 && !gone) { gone = true; waiting = ${back}; ext.loseContext(); }
      gl.clearColor(t / 2, 0.5, 0.5, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
  };
</script>`
  );
  return dir;
}

describe("a WebGL film in Chromium", () => {
  it.each([false, true])("is stopped once its context is lost (restored: %s)", async (back) => {
    const f = await openFilm(film(back));
    try {
      expect((await f.frame(0.5)).length).toBeGreaterThan(1000);
      expect(await f.warnings()).toEqual([]);
      await expect(f.frame(1.5)).rejects.toThrow(/lost its WebGL context \(at 1\.5s; ANGLE/);
      await expect(f.warnings()).rejects.toThrow(/lost its WebGL context \(at the end/);
    } finally {
      await f.close();
    }
  });

  it("is drawn in software when asked, says so in the step log, and fails the command on a loss", () => {
    const dir = film();
    const work = join(dir, "..");
    writeFileSync(join(work, "script.json"), "{}");
    const stills = (times: string) =>
      spawnSync(process.execPath, [CLI, "stills", dir, join(work, "stills"), times], {
        encoding: "utf8",
        env: { ...process.env, MOTION_RENDER_PAGES: "2", MOTION_RENDER_WEBGL: "software" },
      });
    const ok = stills("0.2,0.4");
    expect(ok.stderr).toContain("webgl: software (");
    expect(ok.status).toBe(0);
    expect(stills("1.5").status).toBe(1);
    const steps = readFileSync(join(work, "steps.jsonl"), "utf8").trim().split("\n");
    expect(steps.map((l) => JSON.parse(l))).toMatchObject([
      { cmd: "stills", ok: true, webgl: "software" },
      { cmd: "stills", ok: false, webgl: "software" },
    ]);
  });
});
