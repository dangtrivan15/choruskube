import { describe, it, expect } from "vitest";
import { PAD, type Viewport } from "../dagViewport";
import { lowestClearPan, revealViewport, type RevealInput } from "../canvasReveal";

// A 1216×570 pane with the 358px floating panel: the clear area is 24..834 by 24..546.
function reveal(overrides: Partial<RevealInput> = {}): Viewport | null {
  return revealViewport({
    viewport: { x: 0, y: 0, zoom: 1 },
    width: 1216,
    height: 570,
    insetRight: 358,
    item: { x: 300, y: 200, w: 176, h: 80 },
    ...overrides,
  });
}

describe("revealViewport", () => {
  it("leaves an item already in the clear area alone", () => {
    expect(reveal()).toBeNull();
  });

  it("an item under the panel moves left until its right edge is PAD left of the panel", () => {
    expect(reveal({ item: { x: 1000, y: 200, w: 176, h: 80 } })).toEqual({ x: 1216 - 358 - PAD - 1176, y: 0, zoom: 1 });
  });

  it("(guard: the panel's width counts) with the panel closed it moves only as far as the pane's edge", () => {
    expect(reveal({ insetRight: 0, item: { x: 1100, y: 200, w: 176, h: 80 } })).toEqual({ x: 1216 - PAD - 1276, y: 0, zoom: 1 });
  });

  it("an item left of or above the pane moves right or down until it is PAD inside", () => {
    expect(reveal({ item: { x: -100, y: -50, w: 176, h: 80 } })).toEqual({ x: PAD + 100, y: PAD + 50, zoom: 1 });
  });

  it("an item below the pane moves up until its bottom is PAD above the pane's edge", () => {
    expect(reveal({ item: { x: 300, y: 560, w: 176, h: 80 } })).toEqual({ x: 0, y: 570 - PAD - 640, zoom: 1 });
  });

  it("follows the zoom and never changes it", () => {
    // At 25% it sits at screen 825..869, past the clear area's right edge at 834.
    expect(reveal({ viewport: { x: 0, y: 0, zoom: 0.25 }, item: { x: 3300, y: 200, w: 176, h: 80 } })).toEqual({
      x: 1216 - 358 - PAD - 3476 * 0.25,
      y: 0,
      zoom: 0.25,
    });
  });

  it("an item wider than the clear area keeps its start in view", () => {
    expect(reveal({ width: 400, insetRight: 0, item: { x: 600, y: 200, w: 500, h: 80 } })).toEqual({ x: PAD - 600, y: 0, zoom: 1 });
  });

  it("keeps PAD above a covered strip at the pane's bottom when given one", () => {
    expect(reveal({ insetBottom: 41, item: { x: 300, y: 440, w: 176, h: 80 } })).toEqual({ x: 0, y: 570 - 41 - PAD - 520, zoom: 1 });
  });

  it("clears a strip pinned along the left or top edge", () => {
    const strip = { cover: 240, pinAt: 0 };
    // Panned to -1500, the item at flow 1600 sits at screen 100, under the strip's 0..240.
    expect(reveal({ viewport: { x: -1500, y: 0, zoom: 1 }, item: { x: 1600, y: 200, w: 176, h: 80 }, left: strip })).toEqual({
      x: 240 + PAD - 1600,
      y: 0,
      zoom: 1,
    });
    expect(reveal({ viewport: { x: 0, y: -300, zoom: 1 }, item: { x: 300, y: 310, w: 176, h: 80 }, top: { cover: 40, pinAt: 48 } })).toEqual({
      x: 0,
      y: 40 + PAD - 310,
      zoom: 1,
    });
  });

  it("an item that is part of the left strip moves only when its right edge passes the panel", () => {
    const strip = { cover: 240, pinAt: 0 };
    expect(reveal({ viewport: { x: -1500, y: 0, zoom: 1 }, item: { x: 1500, y: 200, w: 240, h: 58 }, left: strip, onLeftStrip: true })).toBeNull();
    expect(reveal({ viewport: { x: 700, y: 0, zoom: 1 }, item: { x: 0, y: 200, w: 240, h: 58 }, left: strip, onLeftStrip: true })).toEqual({
      x: 1216 - 358 - PAD - 240,
      y: 0,
      zoom: 1,
    });
  });
});

describe("lowestClearPan", () => {
  it("with no strip, keeps PAD from the pane's edge", () => {
    expect(lowestClearPan(100, 0.5)).toBe(PAD - 50);
  });

  it("clears a pinned strip by PAD, or unpins it where that is the smaller pan", () => {
    const strip = { cover: 240, pinAt: 0 };
    // Starting at 1000: pinned, it needs -736; at 260 the strip's own place is already clear at pan 0.
    expect(lowestClearPan(1000, 1, strip)).toBe(240 + PAD - 1000);
    expect(lowestClearPan(260, 1, strip)).toBe(0);
  });
});
