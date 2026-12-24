export interface Point {
  x: number;
  y: number;
}

/** A rectangle given by its centre and half sizes. */
export interface Box extends Point {
  halfW: number;
  halfH: number;
}

export interface Bounds {
  width: number;
  height: number;
}

/** A quadratic curve. When the line is straight, `control` is its midpoint. */
export interface Route {
  start: Point;
  control: Point;
  end: Point;
}

/** Where the line from a box's centre towards `to` leaves the box. */
export function boxExit(from: Box, to: Point, gap: number): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return { x: from.x, y: from.y };
  const t = Math.min(
    dx === 0 ? Infinity : (from.halfW + gap) / Math.abs(dx),
    dy === 0 ? Infinity : (from.halfH + gap) / Math.abs(dy),
  );
  return { x: from.x + dx * t, y: from.y + dy * t };
}

export function pointOn({ start, control, end }: Route, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * start.x + 2 * u * t * control.x + t * t * end.x,
    y: u * u * start.y + 2 * u * t * control.y + t * t * end.y,
  };
}

const SAMPLES = Array.from({ length: 21 }, (_, i) => i / 20);
const BENDS = [0, 36, -36, 56, -56, 80, -80, 110, -110];

/** Straight if nothing is in the way, otherwise the gentlest curve that clears every other box. */
export function routeEdge(from: Box, to: Box, others: readonly Box[], bounds: Bounds): Route {
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const normal = { x: -(to.y - from.y) / length, y: (to.x - from.x) / length };

  const build = (bend: number): Route => {
    // A quadratic curve passes half way to its control point, hence the doubling
    const control = { x: mid.x + normal.x * bend * 2, y: mid.y + normal.y * bend * 2 };
    return { start: boxExit(from, control, 2), control, end: boxExit(to, control, 5) };
  };
  const isClear = (route: Route) =>
    SAMPLES.every((t) => {
      const p = pointOn(route, t);
      return (
        p.x >= 0 &&
        p.y >= 0 &&
        p.x <= bounds.width &&
        p.y <= bounds.height &&
        others.every((b) => Math.abs(p.x - b.x) > b.halfW + 6 || Math.abs(p.y - b.y) > b.halfH + 6)
      );
    });

  for (const bend of BENDS) {
    const route = build(bend);
    if (isClear(route)) return route;
  }
  return build(0);
}

const LABEL_SPOTS = [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78];

/** First spot along the route where a label touches no box and no other label, or null. */
export function placeLabel(
  route: Route,
  size: { halfW: number; halfH: number },
  taken: readonly Box[],
  bounds: Bounds,
): Box | null {
  for (const t of LABEL_SPOTS) {
    const box = { ...pointOn(route, t), ...size };
    const inside =
      box.x - box.halfW >= 0 &&
      box.y - box.halfH >= 0 &&
      box.x + box.halfW <= bounds.width &&
      box.y + box.halfH <= bounds.height;
    const free = taken.every(
      (b) => Math.abs(b.x - box.x) >= b.halfW + box.halfW || Math.abs(b.y - box.y) >= b.halfH + box.halfH,
    );
    if (inside && free) return box;
  }
  return null;
}
