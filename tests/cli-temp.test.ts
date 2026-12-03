// The CLI removes the temp dirs of its work files however it ends (#126): a failed command, or one
// stopped by a signal. Each run gets an empty TMPDIR of its own, which must be empty again after.
import { describe, expect, it } from "vitest";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findFfmpeg } from "../skills/motion-render/scripts/audio.ts";
import { tempDir } from "./helpers.ts";

const CLI = join(import.meta.dirname, "..", "skills", "motion-render", "scripts", "cli.ts");
const TIMING = {
  total: 4,
  scenes: [{ id: "intro", name: "intro", start: 0, dur: 4, speech: 3 }],
};

function script(file: string, body: string): string {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

async function waitFor(file: string): Promise<void> {
  const started = Date.now();
  while (!existsSync(file)) {
    expect(Date.now() - started).toBeLessThan(20_000);
    await new Promise((r) => setTimeout(r, 20));
  }
}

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
    // A "Chromium" that never answers, so stills waits on it after making its look's temp dirs. Its
    // mark says it runs, so Playwright has its own temp dir on the list it cleans up at exit.
    const launched = join(work, "launched");
    const chromium = script(join(work, "chromium"), `echo $$ > '${launched}'\nexec sleep 30`);
    const cli = spawn(process.execPath, [CLI, "stills", film, join(work, "out"), "1"], {
      env: { ...process.env, TMPDIR: tmp, CHROMIUM_PATH: chromium },
      stdio: "ignore",
    });
    const exit = once(cli, "exit");
    await waitFor(launched);
    cli.kill("SIGTERM");
    const [code] = await exit;
    expect(code).toBe(143);
    expect(readdirSync(tmp)).toEqual([]);
  });

  // Node handles a signal only between turns of its event loop, not inside a synchronous ffmpeg: the
  // SIGTERM must still win over the command's own exit when that ffmpeg is done.
  it("are gone, with exit 143 and not 0, after a SIGTERM during a synchronous ffmpeg", async () => {
    const work = tempDir("mr-cli-work-"),
      tmp = tempDir("mr-cli-tmp-");
    writeFileSync(join(work, "timing.json"), JSON.stringify(TIMING));
    const mp4 = join(work, "film.mp4");
    execFileSync(findFfmpeg(), [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=gray:s=320x180:d=4",
      "-c:v",
      "mpeg4",
      mp4,
    ]);
    // an "ffmpeg" that marks its first start and takes a second before the real one's work
    const started = join(work, "started");
    const ffmpeg = script(
      join(work, "ffmpeg"),
      `: > '${started}'\nsleep 1\nexec '${findFfmpeg()}' "$@"`
    );
    const cli = spawn(process.execPath, [CLI, "sheet", work, mp4], {
      env: { ...process.env, TMPDIR: tmp, FFMPEG_PATH: ffmpeg },
      stdio: "ignore",
    });
    const exit = once(cli, "exit");
    await waitFor(started);
    cli.kill("SIGTERM");
    const [code] = await exit;
    expect(code).toBe(143);
    expect(readdirSync(tmp)).toEqual([]);
  });
});
