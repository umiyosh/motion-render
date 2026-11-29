// A frame of an html film is the same whichever frames its page drew before it (#84). build draws on
// several pages at once, each taking the next frame when it is free, so which earlier frames a page
// drew changes from build to build.
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { openFilm } from "../skills/motion-render/scripts/render.ts";
import { writeKit } from "../skills/motion-render/scripts/kit.ts";
import { tempDir } from "./helpers.ts";

// Tweens that write one property while an earlier one is still moving it, as a drop that swells a
// word on every hit does: the later tween starts from the value it finds when it is first drawn.
const PAGE = `<!doctype html>
<html><head><meta charset="utf-8">
<link rel="stylesheet" href="kit/base.css">
<script src="kit/gsap.min.js"></script><script src="kit/timing.js"></script><script src="kit/player.js"></script>
<style>
  body { background: #000; }
  #glow { position:absolute; left:0; top:0; width:1920px; height:540px; background:#fff; }
  .dot { position:absolute; top:700px; width:120px; height:120px; background:#3ed6c4; }
</style></head>
<body><div id="root"><section class="scene" id="a">
  <div id="glow"></div>
  <div class="dot" style="left:100px"></div><div class="dot" style="left:400px"></div><div class="dot" style="left:700px"></div>
</section></div>
<script>
  film.build(function (tl) {
    tl.fromTo("#glow", { opacity: 0 }, { opacity: 1, duration: 1, ease: "none" }, 0);
    tl.to("#glow", { opacity: 0.2, duration: 1, ease: "none" }, 0.5);
    var dots = gsap.timeline();
    dots.to(".dot", { x: 600, duration: 0.6, ease: "none" }, 0);
    dots.to(".dot", { x: 0, duration: 0.8, ease: "none" }, 0.4);
    tl.add(dots, 0.2);
  });
</script>
</body></html>`;

function film(): string {
  const work = tempDir("mr-history-");
  writeFileSync(
    join(work, "timing.json"),
    JSON.stringify({ total: 3, scenes: [{ id: "a", name: "a", start: 0, dur: 3, speech: 1 }] })
  );
  const dir = writeKit(work);
  writeFileSync(join(dir, "index.html"), PAGE);
  return dir;
}

describe("a frame and the frames drawn before it", () => {
  it("draws the same frame whichever earlier frames its page drew", async () => {
    const dir = film();
    const at = 1.2;
    const every = Array.from({ length: Math.round(at * 60) }, (_, i) => i / 60);
    const paths = [[], [0.55], [0.95], [0.3, 0.7, 1.1], every];
    const frames: Buffer[] = [];
    for (const before of paths) {
      const f = await openFilm(dir);
      try {
        for (const t of before) await f.frame(t);
        frames.push(await f.frame(at));
      } finally {
        await f.close();
      }
    }
    const differ = paths.filter((_, i) => !frames[i]!.equals(frames[0]!));
    expect(differ.map((p) => p.slice(0, 4).join(","))).toEqual([]);
  });
});
