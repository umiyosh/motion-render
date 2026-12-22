// "listen": bars after a line in which only the music plays. The scene grid leaves them, the mix turns
// the score up in them, and the narration check does not call them a pause.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findFfmpeg, mix, RATE, scoreVolume } from "../skills/motion-render/scripts/audio.ts";
import { listenLifts, timingTable } from "../skills/motion-render/scripts/beatcli.ts";
import { writeWav } from "../skills/motion-render/scripts/score.ts";
import { narration } from "../skills/motion-render/scripts/sync.ts";
import { loadScript, loadTiming, writeTiming } from "../skills/motion-render/scripts/work.ts";
import { pcmWav, tempDir, voice, workDir } from "./helpers.ts";

const BASE = { bgm: "uk garage", bpm: 120, speed: 1, lead: 0.25, scoreLevel: -10, listenLevel: 0 };
const SCENES = [
  { id: "first", narration: "音を聞いてみよう", listen: 4 },
  { id: "second", narration: "次の説明です" },
];
const SPEECH = { first: 2.6, second: 1.5 };

// The mean level of a sound file between two of its seconds, in dB.
function level(file: string, from: number, to: number): number {
  const cut = `atrim=${from}:${to},volumedetect`;
  const r = spawnSync(findFfmpeg(), ["-i", file, "-af", cut, "-f", "null", "-"]);
  return Number(/mean_volume: (-?[\d.]+) dB/.exec(String(r.stderr))![1]);
}

describe("a scene with listen", () => {
  it("leaves whole bars to the music from the bar line after its narration", () => {
    const work = workDir({ ...BASE, scenes: SCENES }, SPEECH);
    writeTiming(work, loadScript(work));
    const t = loadTiming(work); // as the later commands read it back
    // Bars are 2 s: the voice ends at 2.85 s, the passage runs 4 to 12 s, and the next line follows.
    expect(t.scenes[0]!.listen).toEqual([4, 12]);
    expect(t.scenes[1]!.start).toBe(12);
    expect(timingTable(t)).toContain(
      "first: only the music plays 0:04.00-0:12.00, from bar 2 beat 1"
    );
  });

  it("keeps the bar of a stop after the passage", () => {
    const stop = { ...SCENES[1], section: "drop", stop: true };
    const work = workDir({ ...BASE, scenes: [SCENES[0], stop] }, SPEECH);
    expect(writeTiming(work, loadScript(work)).scenes[1]!.start).toBe(14);
  });

  it("is refused where it cannot be kept", () => {
    const bad = (script: object) => () => loadScript(workDir(script));
    const [first, second] = SCENES;
    expect(bad({ ...BASE, scenes: [{ ...first, listen: 1.5 }, second] })).toThrow(/whole number/);
    expect(bad({ ...BASE, scenes: [first] })).toThrow(/last scene/);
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
    const quiet = level(out, 0, 2.8);
    expect(level(out, 4.1, 11.9) - quiet).toBeCloseTo(10, 0);
    expect(level(out, 12.3, 14)).toBeCloseTo(quiet, 0);
  });

  // The film's own way to its sound: script.json, the timing read back, and the mix, with a tone for
  // the score. Once with silent narration, to hear the score alone, and once with a made-up voice.
  it("is louder in the mixed sound during the passage, and the same before and after it", async () => {
    const work = workDir({ ...BASE, scenes: SCENES }, SPEECH);
    const script = loadScript(work);
    writeTiming(work, script);
    const timing = loadTiming(work);
    const file = join(work, "audio", "score.wav");
    const tone = Float32Array.from(
      { length: Math.ceil(timing.total * RATE) * 2 },
      (_, i) => 0.4 * Math.sin((2 * Math.PI * 440 * Math.floor(i / 2)) / RATE)
    );
    writeWav(tone, file);
    const score = { file, gain: 0.25, lifts: listenLifts(script, timing) };
    const mixed = async (name: string): Promise<string> => {
      const out = join(work, name);
      await mix(work, script, { scenes: timing.scenes, total: timing.total, score }, out);
      return out;
    };
    const alone = await mixed("alone.m4a");
    const before = level(alone, 0.3, 2.7);
    expect(level(alone, 4.1, 11.9) - before).toBeCloseTo(10, 0);
    expect(level(alone, 12.4, 13.8)).toBeCloseTo(before, 0);
    const info = spawnSync(findFfmpeg(), ["-i", alone]);
    expect(String(info.stderr)).toMatch(/Audio: aac.* 48000 Hz, stereo/);

    for (const [id, seconds] of Object.entries(SPEECH))
      writeFileSync(join(work, "audio", `${id}.wav`), pcmWav(voice(seconds)));
    const spoken = await mixed("spoken.m4a");
    expect(level(spoken, 0.3, 2.7)).toBeGreaterThan(before + 1);
    expect(level(spoken, 4.1, 11.9)).toBeCloseTo(level(alone, 4.1, 11.9), 0);
  });
});

describe("the narration check beside listen", () => {
  // 2 s bars; a voice runs from 0.25 s after its scene's start.
  type Row = [id: string, start: number, speech: number, listen?: [number, number]];
  const check = (rows: Row[]) => {
    const scenes = rows.map(([id, start, speech, listen]) => ({
      ...{ id, name: id, start, dur: 0, speech },
      ...(listen ? { listen } : {}),
    }));
    return narration({ total: 40, bpm: 120, scenes }, { lead: 0.25 }, 2);
  };

  it("passes a passage left to the music, and stops the same silence without listen", () => {
    const passed = check([
      ["a", 0, 2.6, [4, 12]],
      ["b", 12, 3],
    ]);
    expect(passed.problems).toEqual([]);
    expect(passed.lines[0]).toContain("longest pause 1.40 s");
    const [problem] = check([
      ["a", 0, 2.6],
      ["b", 12, 3],
    ]).problems;
    expect(problem).toContain('stops for 9.40 s before "b"');
  });

  it("still stops another long silence in a film with listen", () => {
    const { problems } = check([
      ["a", 0, 2.6, [4, 12]],
      ["b", 12, 3],
      ["c", 20, 3],
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('stops for 5.00 s before "c"');
  });

  it("counts the silence around the passage itself", () => {
    const { problems } = check([
      ["a", 0, 2.6, [4, 8]],
      ["b", 12, 3],
    ]);
    expect(problems[0]).toContain('stops for 5.40 s before "b"');
  });
});
