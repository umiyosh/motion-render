// Makes build's MP4 before capture begins.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { limit } from "./limit.ts";
import { FFMPEG_MS } from "./audio.ts";

// The first write a terminal makes to an external disk can wait while macOS decides whether to allow
// it. Inside ffmpeg that wait counted against the minute it has to take each picture, and stopped a
// build at picture 107 (#117). Made here, it only delays the start; ffmpeg then opens it at once.
export async function makeOutput(
  out: string,
  { ms = FFMPEG_MS, noteMs = 5_000 }: { ms?: number; noteMs?: number } = {}
): Promise<void> {
  const note = setTimeout(
    () => console.error(`waiting to write ${out} (macOS may be asking whether to allow it)`),
    noteMs
  );
  try {
    await limit(
      mkdir(dirname(out), { recursive: true }).then(() => writeFile(out, "")),
      ms,
      `making ${out}`
    );
  } finally {
    clearTimeout(note);
  }
}
