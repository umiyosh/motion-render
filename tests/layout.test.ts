import { describe, expect, it } from "vitest";
import {
  findLayoutIssues,
  formatIssue,
  parseBoxes,
  sceneKeys,
  type LayoutBox,
  type LayoutSample,
} from "../skills/motion-render/scripts/layout.ts";

const box = (
  key: number,
  [x = 0, y = 0, w = 0, h = 0]: number[],
  more: Partial<LayoutBox> = {}
): LayoutBox => ({
  key,
  label: `#b${key}`,
  x,
  y,
  w,
  h,
  cut: false,
  anc: [],
  ok: false,
  under: null,
  text: null,
  ...more,
});

// The same boxes at t = 0, 0.2, 0.4 ...
const held = (boxes: LayoutBox[], n = 3): LayoutSample[] =>
  Array.from({ length: n }, (_, i) => ({ t: i / 5, boxes }));

describe("findLayoutIssues", () => {
  it("reports two still boxes that partly overlap, once, with the span", () => {
    const issues = findLayoutIssues(held([box(1, [0, 0, 100, 50]), box(2, [80, 10, 100, 50])], 4));
    expect(issues).toEqual([
      { kind: "overlap", from: 0.2, to: 0.6, message: "#b1 and #b2 partly overlap" },
    ]);
    expect(formatIssue(issues[0]!)).toBe("0.2-0.6s: #b1 and #b2 partly overlap");
  });

  it("leaves alone a box inside another, boxes that only touch, and nested elements", () => {
    const boxes = [
      box(1, [0, 0, 400, 200]),
      box(2, [20, 20, 100, 50]), // drawn inside 1 without being its child
      box(3, [400, 0, 100, 50]), // touches 1's right edge
      box(4, [380, 150, 100, 100], { anc: [1] }), // a child sticking out is "outside", not overlap
    ];
    expect(findLayoutIssues(held(boxes)).map((i) => i.kind)).toEqual(["outside"]);
  });

  it("does not report a box while it moves, nor a pose held for a single sample", () => {
    const card = box(1, [0, 0, 400, 200]);
    const chip = (x: number) => box(2, [x, 50, 100, 40]);
    const samples = [0, 200, 340, 360, 380].map((x, i) => ({ t: i / 5, boxes: [card, chip(x)] }));
    expect(findLayoutIssues(samples)).toEqual([]);
    // Still for two samples in a row: reported.
    samples.push({ t: 1, boxes: [card, chip(380)] }, { t: 1.2, boxes: [card, chip(380)] });
    expect(findLayoutIssues(samples)).toHaveLength(1);
  });

  it("counts a box that drifts a couple of px per sample (push-in, breathing) as still", () => {
    const card = box(1, [0, 0, 100, 50]);
    const drift = (i: number) => box(2, [80 + 2 * i, 10, 100 + 2 * i, 50]);
    const samples = [0, 1, 2].map((i) => ({ t: i / 5, boxes: [card, drift(i)] }));
    expect(findLayoutIssues(samples).map((i) => i.kind)).toEqual(["overlap"]);
  });

  it("reports a box sticking out of its parent, out of the frame, or hidden under another", () => {
    const boxes = [
      box(1, [100, 100, 300, 200]),
      box(2, [350, 120, 100, 40], { anc: [1] }),
      box(3, [1880, 500, 100, 40], { cut: true }),
      box(4, [600, 600, 100, 60], { under: 5 }),
      box(5, [640, 580, 200, 120]),
    ];
    expect(findLayoutIssues(held(boxes)).map(formatIssue)).toEqual([
      "0.2-0.4s: #b2 sticks out of #b1",
      "0.2-0.4s: #b3 is cut off by the frame",
      "0.2-0.4s: #b4 is hidden under #b5",
    ]);
  });

  it("lets a marked thing with no text run off the frame, but never text", () => {
    const boxes = [
      box(1, [-200, -100, 2400, 1300], { cut: true, ok: true }), // a tilted desk canvas
      box(2, [1880, 500, 100, 40], { cut: true, ok: true, text: { px: 40, contrast: 7 } }),
    ];
    expect(findLayoutIssues(held(boxes)).map(formatIssue)).toEqual([
      "0.2-0.4s: #b2 is cut off by the frame",
    ]);
  });

  it("does not call a card hidden by a chip resting inside it", () => {
    const boxes = [box(1, [0, 0, 600, 120], { under: 2 }), box(2, [340, 30, 240, 64])];
    expect(findLayoutIssues(held(boxes))).toEqual([]);
  });

  it("reports text that is too small or too faint, with the bar for large text lower", () => {
    const boxes = [
      box(1, [0, 0, 100, 30], { text: { px: 20, contrast: 7 } }),
      box(2, [0, 100, 100, 30], { text: { px: 30, contrast: 3.7 } }),
      box(3, [0, 200, 300, 60], { text: { px: 48, contrast: 3.7 } }), // large: 3:1 is enough
      box(4, [0, 300, 100, 30], { text: { px: 30, contrast: null } }), // faded: not measured
    ];
    expect(findLayoutIssues(held(boxes)).map((i) => i.message)).toEqual([
      "#b1 is 20px, smaller than 24px",
      "#b2 has contrast 3.7:1, needs 4.5:1",
    ]);
  });

  it("times text on screen against the size it settles at, not a size it lands through", () => {
    // Samples every 0.1 s: empty at 0, then the text from 0.1 s with these sizes, then gone.
    const shown = (sizes: number[]): LayoutSample[] =>
      [
        [],
        ...sizes.map((px) => [box(1, [0, 0, 200, 40], { text: { px, contrast: 7, chars: 2 } })]),
        [],
      ].map((boxes, i) => ({ t: i / 10, boxes }));
    // A 30px line that slams down from 78px: on screen for 1 s, never big once it has landed.
    expect(findLayoutIssues(shown([78, 60, 42, 30, 30, 30, 30, 30, 30, 30]))).toEqual([]);
    // A word that slams down to 60px and is gone 0.5 s later is still too brief to read.
    expect(findLayoutIssues(shown([156, 120, 84, 60, 60])).map(formatIssue)).toEqual([
      "0.1-0.6s: #b1 is on screen for 0.5s, needs 2.0s (big text stays 2 s, and 1 s per 4 characters)",
    ]);
  });

  it("skips boxes marked data-layout-ok", () => {
    const boxes = [box(1, [0, 0, 100, 50]), box(2, [80, 10, 100, 50], { ok: true })];
    expect(findLayoutIssues(held(boxes))).toEqual([]);
  });
});

describe("sceneKeys", () => {
  // A Motion film builds each scene's DOM anew: the same element indices, the same labels.
  const parts = [
    { a0: 0, dur: 1 },
    { a0: 1, dur: 1 },
  ];
  const pair = () => [
    box(1, [0, 0, 100, 50], { anc: [0] }),
    box(2, [90, 10, 100, 50], { anc: [0], under: 1 }),
  ];

  it("keeps the findings of two scenes apart", () => {
    const samples = [0.2, 0.4, 0.6, 1.2, 1.4, 1.6].map((t) => ({
      t,
      boxes: sceneKeys(pair(), parts, t),
    }));
    // Without the scenes' own keys this is one finding over 0.4-1.6s.
    expect(findLayoutIssues(samples).map(formatIssue)).toEqual([
      "0.4-0.6s: #b2 is hidden under #b1",
      "1.4-1.6s: #b2 is hidden under #b1",
    ]);
  });

  it("moves a box's key, its ancestors and what covers it into its scene's range", () => {
    const [a, b] = sceneKeys(pair(), parts, 1.5);
    const [c, d] = sceneKeys(pair(), parts, 0.5);
    expect([a!.key, b!.key].some((k) => k === c!.key || k === d!.key)).toBe(false);
    expect(b!.under).toBe(a!.key);
    expect(b!.anc).toEqual(a!.anc);
    // Past the last scene (the film's very end) a box stays in the last scene's range.
    expect(sceneKeys(pair(), parts, 2)[0]!.key).toBe(a!.key);
  });
});

describe("parseBoxes", () => {
  it("accepts the page's snapshot and rejects anything else", () => {
    const b = box(1, [0, 0, 10, 10], { anc: [0], under: 3 });
    expect(parseBoxes([b])).toEqual([b]);
    expect(() => parseBoxes({})).toThrow("malformed");
    expect(() => parseBoxes([{ ...b, x: "0" }])).toThrow("malformed");
    expect(() => parseBoxes([{ ...b, anc: ["1"] }])).toThrow("malformed");
    const t = { ...b, text: { px: 30, contrast: null } };
    expect(parseBoxes([t])).toEqual([t]);
    expect(() => parseBoxes([{ ...b, text: { px: "30", contrast: 4 } }])).toThrow("malformed");
    expect(() => parseBoxes([{ ...b, text: undefined }])).toThrow("malformed");
  });
});
