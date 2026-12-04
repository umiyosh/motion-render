import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { removeTempDirs, tempDir } from "../skills/motion-render/scripts/temp.ts";

describe("a command's temp dirs", () => {
  it("are all removed at its end, with the files in them", () => {
    const a = tempDir("mr-temp-"),
      b = tempDir("mr-temp-");
    writeFileSync(join(a, "raw.png"), "png");
    removeTempDirs();
    expect([existsSync(a), existsSync(b)]).toEqual([false, false]);
  });
});
