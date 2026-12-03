// The CLI removes the temp dirs of its work files however it ends (#126): a failed command, or one
// stopped by a signal. Each run gets an empty TMPDIR of its own, which must be empty again after.
import { describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./helpers.ts";

const CLI = join(import.meta.dirname, "..", "skills", "motion-render", "scripts", "cli.ts");
const TIMING = {
  total: 4,
  scenes: [{ id: "intro", name: "intro", start: 0, dur: 4, speech: 3 }],
};

describe("the CLI's temp dirs", () => {
  it("are gone after a command that fails", () => {
    const work = tempDir("mr-cli-work-"),
      tmp = tempDir("mr-cli-tmp-");
    writeFileSync(join(work, "timing.json"), JSON.stringify(TIMING));
    const mp4 = join(work, "broken.mp4");
    writeFileSync(mp4, "not an mp4");
    // sheet makes its temp dir for the tiles, then fails reading the first one from the MP4
    const r = spawnSync(process.execPath, [CLI, "sheet", work, mp4], {
      env: { ...process.env, TMPDIR: tmp },
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/ffmpeg/);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("are gone after a command stopped by SIGTERM", async () => {
    const work = tempDir("mr-cli-work-"),
      tmp = tempDir("mr-cli-tmp-"),
      film = join(work, "film");
    writeFileSync(
      join(work, "script.json"),
      JSON.stringify({ bgm: "x", look: "paper", scenes: [{ id: "intro", narration: "hi" }] })
    );
    writeFileSync(join(work, "timing.json"), JSON.stringify(TIMING));
    for (const f of ["index.html", "artifact-type/app.js", "artifact-type/app.css", "cut.js"]) {
      mkdirSync(join(film, f, ".."), { recursive: true });
      writeFileSync(join(film, f), "");
    }
    mkdirSync(join(film, "modules"));
    writeFileSync(join(film, "modules", "scenes.json"), "[]");
    // a "Chromium" that never answers, so stills waits on it after making its look's temp dirs
    const chromium = join(work, "chromium");
    writeFileSync(chromium, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(chromium, 0o755);
    const cli = spawn(process.execPath, [CLI, "stills", film, join(work, "out"), "1"], {
      env: { ...process.env, TMPDIR: tmp, CHROMIUM_PATH: chromium },
      stdio: "ignore",
    });
    const exit = once(cli, "exit");
    const started = Date.now();
    while (!readdirSync(tmp).some((n) => n.startsWith("mr-still-"))) {
      expect(Date.now() - started).toBeLessThan(20_000);
      await new Promise((r) => setTimeout(r, 20));
    }
    cli.kill("SIGTERM");
    const [code] = await exit;
    expect(code).toBe(143);
    expect(readdirSync(tmp)).toEqual([]);
  });
});
