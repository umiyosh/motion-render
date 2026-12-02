// Smoke test of what the layout check takes from the real Motion player, which is not a published
// API: the scene's DOM in an iframe with #film-root, and __animation.seek(t) laying it out at t.
// The player (artifact-type/app.js, about 3 MB) comes with each film and is not ours to commit, so
// this runs on a local Motion film dir: MOTION_FILM=<work>/film npx vitest run tests/motion-player.
// It fails loudly when the player changes in a way the check would only warn about.
import { afterEach, describe, expect, it, vi } from "vitest";
import { openFilm } from "../skills/motion-render/scripts/render.ts";

const dir = process.env.MOTION_FILM;

describe.skipIf(!dir)("the real Motion player", () => {
  afterEach(() => vi.restoreAllMocks());

  it("lays out each scene at t, in a film frame the check can look into", async () => {
    const errors = vi.spyOn(console, "error");
    const film = await openFilm(dir!);
    try {
      const [a, b] = film.meta.parts;
      expect(b, "the film needs two scenes").toBeDefined();
      const mid = (p: typeof a) => p!.a0 + p!.dur / 2;
      const first = await film.inspect(mid(a));
      expect(errors).not.toHaveBeenCalled();
      expect(first.length).toBeGreaterThan(0);
      const second = await film.inspect(mid(b));
      // Another scene: other elements, in a key range of its own.
      expect(second.map((x) => x.label)).not.toEqual(first.map((x) => x.label));
      expect(Math.min(...second.map((x) => x.key))).toBeGreaterThan(
        Math.max(...first.map((x) => x.key))
      );
      // Back from a later time, the DOM is what the time alone makes it.
      expect(await film.inspect(mid(a))).toEqual(first);
      // The player's canvas#fx covers every scene; it must be left out, or it hides everything.
      expect(first.some((x) => x.label.startsWith("canvas#fx"))).toBe(false);
    } finally {
      await film.close();
    }
  });
});
