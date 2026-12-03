// build makes its MP4 before capture, so a slow first open of it (macOS asking whether a terminal
// may write to an external disk) delays the start instead of stopping ffmpeg's capture (#117).
// A FIFO stands in for that disk: opening it waits until a reader comes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { makeOutput } from "../skills/motion-render/scripts/output.ts";
import { tempDir } from "./helpers.ts";

function slowOutput(): string {
  const out = join(tempDir("mr-out-"), "film.mp4");
  execFileSync("mkfifo", [out]);
  return out;
}

// lets the open that makeOutput is waiting on go through; done once its empty write is read
function answer(out: string): Promise<unknown> {
  return once(createReadStream(out).resume(), "close");
}

describe("the build's output", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("waits for a slow open, saying what it waits for", async () => {
    const out = slowOutput();
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const made = makeOutput(out, { noteMs: 100 });
    await new Promise((r) => setTimeout(r, 400));
    expect(said).toHaveBeenCalledWith(expect.stringMatching(/waiting to write .*film\.mp4/));
    const read = answer(out);
    await expect(made).resolves.toBeUndefined();
    await read;
  });

  it("fails after its limit when the open never comes back", async () => {
    const out = slowOutput();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(makeOutput(out, { ms: 300, noteMs: 100 })).rejects.toThrow(
      /making .*film\.mp4 did not finish in 0\.3s/
    );
    await answer(out);
  });
});
