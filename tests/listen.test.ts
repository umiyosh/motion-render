// "listen": bars after a line in which only the music plays. The scene grid leaves them, the mix turns
// the score up in them, and the narration check does not call them a pause.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findFfmpeg, scoreVolume } from "../skills/motion-render/scripts/audio.ts";
import { listenLifts, timingTable } from "../skills/motion-render/scripts/beatcli.ts";
import { loadScript, loadTiming, writeTiming } from "../skills/motion-render/scripts/work.ts";
import { tempDir, workDir } from "./helpers.ts";

const BASE = { bgm: "uk garage", bpm: 120, speed: 1, lead: 0.25, scoreLevel: -10, listenLevel: 0 };
const SCENES = [
  { id: "ask", narration: "耳を向けてください", listen: 4 },
  { id: "credit", narration: "いまの曲も" },
];
const SPEECH = { ask: 2.6, credit: 1.5 };

describe("a scene with listen", () => {
  it("leaves whole bars to the music from the bar line after its narration", () => {
    const work = workDir({ ...BASE, scenes: SCENES }, SPEECH);
    writeTiming(work, loadScript(work));
    const t = loadTiming(work); // as the later commands read it back
    // Bars are 2 s: the voice ends at 2.85 s, the passage runs 4 to 12 s, and the next line follows.
    expect(t.scenes[0]!.listen).toEqual([4, 12]);
    expect(t.scenes[1]!.start).toBe(12);
    expect(timingTable(t)).toContain(
      "ask: only the music plays 0:04.00-0:12.00, from bar 2 beat 1"
    );
  });

  it("keeps the bar of a stop after the passage", () => {
    const stop = { ...SCENES[1], section: "drop", stop: true };
    const work = workDir({ ...BASE, scenes: [SCENES[0], stop] }, SPEECH);
    expect(writeTiming(work, loadScript(work)).scenes[1]!.start).toBe(14);
  });

  it("is refused where it cannot be kept", () => {
    const bad = (script: object) => () => loadScript(workDir(script));
    const [ask, credit] = SCENES;
    expect(bad({ ...BASE, scenes: [{ ...ask, listen: 1.5 }, credit] })).toThrow(/whole number/);
    expect(bad({ ...BASE, scenes: [ask] })).toThrow(/last scene/);
    expect(bad({ ...BASE, bpm: undefined, scenes: SCENES })).toThrow(/needs "bpm"/);
  });

  it("turns the score up in the passage only, by listenLevel", () => {
    const work = workDir({ ...BASE, scenes: SCENES }, SPEECH);
    const script = loadScript(work);
    const lifts = listenLifts(script, writeTiming(work, script));
    expect(lifts).toEqual([{ db: 10, up: [2.85, 4], down: [12, 12.25] }]);
    expect(listenLifts({ lead: 0.25, scoreLevel: -10 }, loadTiming(work))).toEqual([]);

    // A steady tone through the filter: its level before, in and after the passage.
    const out = join(tempDir(), "lift.wav");
    const tone = "sine=f=440:r=48000:d=14";
    const af = scoreVolume({ file: "", gain: 0.25, lifts });
    const made = spawnSync(findFfmpeg(), [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      tone,
      "-af",
      af,
      out,
    ]);
    expect(String(made.stderr)).toBe("");
    const level = (from: number, to: number): number => {
      const cut = `atrim=${from}:${to},volumedetect`;
      const r = spawnSync(findFfmpeg(), ["-i", out, "-af", cut, "-f", "null", "-"]);
      return Number(/mean_volume: (-?[\d.]+) dB/.exec(String(r.stderr))![1]);
    };
    const quiet = level(0, 2.8);
    expect(level(4.1, 11.9) - quiet).toBeCloseTo(10, 0);
    expect(level(12.3, 14)).toBeCloseTo(quiet, 0);
  });
});
