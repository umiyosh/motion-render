// One contact sheet of a film's MP4 for a critic: the middle of every scene, a beat before, on and
// after each drop, and the final hit, four to a row. A critic reads one image instead of a hundred
// frames, which keeps a review round to minutes.
import { writeFileSync } from "node:fs";
import { tempDir } from "./temp.ts";
import { join } from "node:path";
import { ffmpegSync } from "./audio.ts";
import { clock, type Timing } from "./work.ts";

interface Shot {
  t: number;
  label: string;
}

// How a sheet is laid out: a critic's has four small tiles to a row, the maker's own stills three
// larger ones, to judge lettering and line weight without opening each still.
interface Grid {
  w: number;
  h: number;
  cols: number;
}
const REVIEW: Grid = { w: 480, h: 270, cols: 4 };
const STILLS: Grid = { w: 640, h: 360, cols: 3 };

// The moments worth seeing, in time order.
function sheetShots(timing: Timing): Shot[] {
  const beat = timing.bpm ? 60 / timing.bpm : 0.5;
  const shots: Shot[] = [];
  for (const s of timing.scenes) {
    if (s.section === "drop")
      shots.push(
        { t: s.start - beat, label: `${s.id}: a beat before the drop` },
        { t: s.start + 0.02, label: `${s.id}: the drop` },
        { t: s.start + beat, label: `${s.id}: a beat after` }
      );
    shots.push({ t: s.start + s.dur / 2, label: `${s.id}: middle` });
  }
  if (timing.end !== undefined) shots.push({ t: timing.end + 0.05, label: "the final hit" });
  return shots.filter((s) => s.t >= 0 && s.t < timing.total).sort((a, b) => a.t - b.t);
}

// A picture of the MP4 at t, as PNG.
export function mp4Picture(mp4: string): (t: number) => Promise<Buffer> {
  return (t) =>
    Promise.resolve(
      ffmpegSync(
        ["-v", "error", "-ss", t.toFixed(3), "-i", mp4, "-frames:v", "1"].concat([
          "-f",
          "image2",
          "-c:v",
          "png",
          "-",
        ]),
        `read ${mp4} at ${t}s`
      )
    );
}

// Writes the sheet and, next to it, a .txt naming each tile; returns those names. `picture` gives
// the film at a time: from its MP4 (mp4Picture), or drawn by the film's pages before any build.
export async function writeSheet(
  picture: (t: number) => Promise<Buffer>,
  timing: Timing,
  out: string
): Promise<string[]> {
  const shots = sheetShots(timing);
  const dir = tempDir("mr-sheet-");
  const files = await Promise.all(
    shots.map(async (s, i) => {
      const f = join(dir, `${String(i).padStart(3, "0")}.png`);
      writeFileSync(f, await picture(s.t));
      return f;
    })
  );
  return tile(files, shots, out, REVIEW);
}

// The stills in `files` on one sheet, each named by its second.
export function writeStillsSheet(files: string[], times: number[], out: string): string[] {
  const shots = times.map((t) => ({ t, label: `${t.toFixed(2)}s` }));
  return tile(files, shots, out, STILLS);
}

// Tiles the pictures onto one sheet, and writes and returns the name of each tile.
function tile(files: string[], shots: Shot[], out: string, { w: W, h: H, cols }: Grid): string[] {
  const n = Math.ceil(files.length / cols) * cols;
  const inputs = files.flatMap((f) => ["-i", f]);
  for (let i = files.length; i < n; i++)
    inputs.push("-f", "lavfi", "-i", `color=c=black:s=${W}x${H}:d=1`);
  const layout = Array.from(
    { length: n },
    (_, i) => `${(i % cols) * W}_${Math.floor(i / cols) * H}`
  ).join("|");
  const scaled = Array.from({ length: n }, (_, i) => `[${i}:v]scale=${W}:${H}[s${i}];`).join("");
  const stack = Array.from({ length: n }, (_, i) => `[s${i}]`).join("");
  ffmpegSync(
    [
      "-v",
      "error",
      "-y",
      ...inputs,
      "-filter_complex",
      `${scaled}${stack}xstack=inputs=${n}:layout=${layout}`,
      "-frames:v",
      "1",
      out,
    ],
    "tile the sheet"
  );
  const names = shots.map(
    (s, i) =>
      `${i + 1} (row ${Math.floor(i / cols) + 1}, column ${(i % cols) + 1}): ${clock(s.t)} ${s.label}`
  );
  writeFileSync(out.replace(/\.png$/, "") + ".txt", names.join("\n") + "\n");
  return names;
}

export function printSheet(file: string, names: string[]): void {
  for (const n of names) console.log(n);
  console.log(
    `sheet: ${file} (${names.length} frames; names in ${file.replace(/\.png$/, "")}.txt)`
  );
}
