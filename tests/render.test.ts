// Smoke tests in headless Chromium against a stub of the Motion player (tests/fixtures/player).
import { describe, expect, it } from "vitest";
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { capturePages, checkFilmDir, openFilm } from "../skills/motion-render/scripts/render.ts";
import { prepare } from "../skills/motion-render/scripts/store.ts";
import { SCRIPT, tempDir, wav, workDir } from "./helpers.ts";

const FIXTURES = join(import.meta.dirname, "fixtures");
const CLI = join(import.meta.dirname, "..", "skills", "motion-render", "scripts", "cli.ts");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

function filmDir(): string {
  const dir = join(tempDir(), "film");
  prepare(join(FIXTURES, "store"), dir);
  cpSync(join(FIXTURES, "player"), dir, { recursive: true });
  return dir;
}

describe("openFilm", () => {
  it("loads the film, reads its scene layout, draws frames, and keeps the film off the network", async () => {
    const film = await openFilm(filmDir());
    try {
      expect(film.meta).toEqual({
        duration: 3.5,
        parts: [
          { key: "intro", a0: 0, dur: 1.5 },
          { key: "flow", a0: 1.5, dur: 2 },
        ],
      });
      const first = await film.frame(0.5);
      const second = await film.frame(2);
      expect(first.subarray(0, 4)).toEqual(PNG);
      expect(second.equals(first)).toBe(false);
      expect(await film.warnings()).toEqual(["warn: network: blocked"]);
    } finally {
      await film.close();
    }
  });

  it("reports a film that fails to load", async () => {
    const dir = filmDir();
    writeFileSync(join(dir, "cut.js"), "FAIL");
    await expect(openFilm(dir)).rejects.toThrow("film failed to load: cut.js threw");
  });

  it("asks for prepare when the film dir is incomplete", () => {
    expect(() => checkFilmDir(tempDir())).toThrow(
      /is not a film dir \(missing: index\.html.*Run "motion-render prepare"/
    );
  });
});

describe("motion-render command", () => {
  it("prepares a film from the store and writes stills, as the skill runs it", () => {
    const work = tempDir();
    const run = (...args: string[]) =>
      execFileSync(process.execPath, [CLI, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });

    expect(run("prepare", join(FIXTURES, "store"), join(work, "film"))).toContain(
      "modules: base.css, scenes.json"
    );
    cpSync(join(FIXTURES, "player"), join(work, "film"), { recursive: true });
    expect(run("stills", join(work, "film"), join(work, "stills"), "0.5,2")).toContain(
      "done: 2 stills"
    );
    expect(readdirSync(join(work, "stills")).sort()).toEqual([
      "stills-sheet.png",
      "stills-sheet.txt",
      "t_0.50.png",
      "t_2.00.png",
    ]);
    expect(readFileSync(join(work, "stills", "t_2.00.png")).subarray(0, 4)).toEqual(PNG);
    expect(existsSync(join(work, "film", "cut.js"))).toBe(true);
  });

  it("prints its version and rejects unknown commands with usage", () => {
    const version = JSON.parse(readFileSync(join(CLI, "..", "..", "package.json"), "utf8")).version;
    expect(execFileSync(process.execPath, [CLI, "--version"], { encoding: "utf8" }).trim()).toBe(
      version
    );
    expect(() => execFileSync(process.execPath, [CLI, "nope"], { stdio: "pipe" })).toThrow(
      /unknown command or wrong arguments/
    );
  });
});

describe("layout check of a Motion film", () => {
  // The CLI as a real process: stdout, stderr and whether it failed.
  const runCli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      env: { ...process.env, MOTION_RENDER_PAGES: "1" },
    });
    return { ok: r.status === 0, out: r.stdout, err: r.stderr };
  };
  const OVERLAP = 'div.card "左" and div.card "右" partly overlap';

  it("reports the cards that overlap in each scene, and not the player's #fx or a drifting backdrop", () => {
    const r = runCli("check", filmDir());
    expect(r.ok).toBe(false);
    // One finding per scene: the scenes' DOMs reuse the same element indices.
    expect(r.err.split("\n").filter((l) => l.startsWith("layout:"))).toEqual([
      `layout: 0.1-1.4s: ${OVERLAP}`,
      `layout: 1.6-3.4s: ${OVERLAP}`,
      "layout: 2 issues",
    ]);
    expect(r.err).toContain("2 layout issues in");
  });

  it("warns and checks nothing when the player has no film frame, without stopping", () => {
    const dir = filmDir();
    writeFileSync(join(dir, "cut.js"), "NOFRAME");
    const r = runCli("check", dir);
    expect(r.err).toMatch(/warning: .*film frame/);
    expect(r.ok).toBe(true);
    expect(r.out).toContain("layout ok");
  });

  it("stops build before drawing, as for an html film", () => {
    const work = workDir(SCRIPT, { intro: 1, flow: 1.5 });
    const scenes = [
      { id: "intro", name: "Intro", start: 0, dur: 1.5, speech: 1 },
      { id: "flow", name: "flow", start: 1.5, dur: 2, speech: 1.5 },
    ];
    writeFileSync(join(work, "timing.json"), JSON.stringify({ total: 3.5, scenes }));
    writeFileSync(join(work, "audio", "bgm.json"), JSON.stringify({ file: "bgm.wav" }));
    writeFileSync(join(work, "audio", "bgm.wav"), wav(3.5));
    cpSync(filmDir(), join(work, "film"), { recursive: true });
    const out = join(work, "out.mp4");
    const r = runCli("build", work, out);
    expect(r.ok).toBe(false);
    expect(r.err).toContain(`layout: 0.1-1.4s: ${OVERLAP}`);
    expect(r.err).toContain(
      "fix the layout issues above in the Motion film's scenes, then build again"
    );
    expect(existsSync(out)).toBe(false);
  });
});

describe("capturePages", () => {
  const saved = process.env.MOTION_RENDER_PAGES;
  const withEnv = (v: string | undefined, fn: () => void) => {
    if (v === undefined) delete process.env.MOTION_RENDER_PAGES;
    else process.env.MOTION_RENDER_PAGES = v;
    try {
      fn();
    } finally {
      if (saved === undefined) delete process.env.MOTION_RENDER_PAGES;
      else process.env.MOTION_RENDER_PAGES = saved;
    }
  };

  it("uses MOTION_RENDER_PAGES, or 1 to 8 pages from the cores", () => {
    withEnv("3", () => expect(capturePages()).toBe(3));
    withEnv(undefined, () => {
      const n = capturePages();
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(8);
    });
  });

  it("rejects a value that is not a whole number of 1 or more", () => {
    for (const v of ["0", "-1", "1.5", "two"])
      withEnv(v, () => expect(() => capturePages()).toThrow(/MOTION_RENDER_PAGES must be/));
  });
});
