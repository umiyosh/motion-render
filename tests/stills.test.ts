// The files of a stills run: one name per second, and a sheet that always belongs to the last run.
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { startStills } from "../skills/motion-render/scripts/sheet.ts";
import { tempDir } from "./helpers.ts";

const names = (list: string): string[] => startStills(tempDir(), list).map((s) => basename(s.file));

describe("the files of a stills run", () => {
  it("are named by their second, in time order, each second once", () => {
    expect(names("12,0.5,3,0.5")).toEqual(["t_0.50.png", "t_3.00.png", "t_12.00.png"]);
  });

  it("keep apart two seconds that round to the same name", () => {
    expect(names("0.501,0.504,2")).toEqual(["t_0.501.png", "t_0.504.png", "t_2.00.png"]);
  });

  it("drop the sheet of the run before, and leave preview's sheet and older stills alone", () => {
    const dir = tempDir();
    const kept = ["sheet.png", "sheet.txt", "t_9.00.png"];
    for (const f of [...kept, "stills-sheet.png", "stills-sheet.txt"])
      writeFileSync(join(dir, f), "old");
    startStills(dir, "0.5");
    expect(readdirSync(dir).sort()).toEqual(kept);
  });

  it("refuse a second that is no number before touching the folder", () => {
    const dir = join(tempDir(), "stills");
    expect(() => startStills(dir, "0.5,x")).toThrow(/times must be numbers/);
    expect(existsSync(dir)).toBe(false);
  });
});
