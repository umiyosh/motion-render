// The layout check sees what a clip-path leaves on screen (#82): a frame not drawn yet, clipped to
// nothing, is not on top of the title next to it.
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { openFilm } from "../skills/motion-render/scripts/render.ts";
import { checkLayout, formatIssue } from "../skills/motion-render/scripts/layout.ts";
import { writeKit } from "../skills/motion-render/scripts/kit.ts";
import { tempDir } from "./helpers.ts";

const TIMING = {
  total: 1,
  scenes: [{ id: "intro", name: "Intro", start: 0, dur: 1, speech: 0.8 }],
};

// Frames that are not drawn yet, each clipped to nothing in its own way, and one drawn frame. A title
// crosses the corner of each, but on screen only the drawn frame meets its title.
const PAGE = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<link rel="stylesheet" href="kit/fonts.css"><link rel="stylesheet" href="kit/base.css">
<script src="kit/gsap.min.js"></script><script src="kit/timing.js"></script><script src="kit/player.js"></script>
<style>
  body { background: #0b1622; color: #e9f0f7; }
  .frame { position:absolute; width:700px; height:300px; border:4px solid #3ed6c4; }
  h1 { position:absolute; margin:0; font-size:60px; }
</style></head>
<body><div id="root">
  <section class="scene" id="intro">
    <div id="f1" class="frame layer-line" style="left:200px; top:200px; clip-path: inset(0 100% 0 0)"></div>
    <h1 id="t1" style="left:150px; top:170px">見出し一</h1>
    <div id="f2" class="frame layer-line" style="left:1000px; top:200px; clip-path: polygon(0 0, 0 0, 0 0)"></div>
    <h1 id="t2" style="left:950px; top:170px">見出し二</h1>
    <div id="f3" class="frame layer-line" style="left:1000px; top:600px; clip-path: circle(0)"></div>
    <h1 id="t3" style="left:950px; top:570px">見出し三</h1>
    <div id="f4" class="frame layer-line" style="left:200px; top:600px"></div>
    <h1 id="t4" style="left:150px; top:570px">見出し四</h1>
  </section>
</div>
<script>film.build(function (tl) {});</script>
</body></html>`;

describe("clip-path in the layout check", () => {
  it("counts a frame clipped to nothing as hidden, not as overlapping a title", async () => {
    const work = tempDir("mr-clip-");
    writeFileSync(join(work, "timing.json"), JSON.stringify(TIMING));
    const dir = writeKit(work);
    writeFileSync(join(dir, "index.html"), PAGE);
    const film = await openFilm(dir);
    try {
      expect((await checkLayout(film))?.map(formatIssue)).toEqual([
        `0.1-0.9s: #f4 and #t4 "見出し四" partly overlap`,
      ]);
    } finally {
      await film.close();
    }
  });
});
