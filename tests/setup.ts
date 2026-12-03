// Each test file's temp dirs, its own (helpers.ts) and those the scripts made for it, go when it ends.
import { afterAll } from "vitest";
import { removeTempDirs } from "../skills/motion-render/scripts/temp.ts";

afterAll(removeTempDirs);
