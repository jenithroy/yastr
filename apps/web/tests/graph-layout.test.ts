import { describe, expect, it } from 'vitest';
import { placeLabel, pointOn, routeEdge, type Box } from '../src/lib/graph-layout.js';

const bounds = { width: 600, height: 400 };
const box = (x: number, y: number): Box => ({ x, y, halfW: 50, halfH: 20 });

describe('graph layout', () => {
  it('draws a straight line when nothing is in the way', () => {
    const route = routeEdge(box(60, 200), box(540, 200), [], bounds);
    expect(route.control).toEqual({ x: 300, y: 200 });
    expect(route.start.x).toBeCloseTo(112);
    expect(route.end.x).toBeCloseTo(485);
  });

  it('bends around a box that sits between the two ends', () => {
    const blocker = box(300, 200);
    const route = routeEdge(box(60, 200), box(540, 200), [blocker], bounds);
    for (let t = 0; t <= 1; t += 0.05) {
      const p = pointOn(route, t);
      expect(Math.abs(p.x - blocker.x) > blocker.halfW || Math.abs(p.y - blocker.y) > blocker.halfH).toBe(true);
    }
  });

  it('moves a label off anything already there, and drops it when there is no room', () => {
    const route = routeEdge(box(60, 200), box(540, 200), [], bounds);
    const size = { halfW: 30, halfH: 8 };
    const first = placeLabel(route, size, [], bounds)!;
    const second = placeLabel(route, size, [first], bounds)!;
    expect(Math.abs(first.x - second.x)).toBeGreaterThanOrEqual(60);
    expect(placeLabel(route, size, [{ x: 300, y: 200, halfW: 300, halfH: 200 }], bounds)).toBeNull();
  });
});
