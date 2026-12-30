import { useMemo, type KeyboardEvent, type ReactNode } from 'react';
import { useElementWidth } from '../hooks/useElementWidth';
import type {
  OntologySchemaGraphPayload,
  OntologyTraversalNode,
  OntologyTraversalPayload,
} from '../lib/api';
import { placeLabel, routeEdge, type Box, type Point } from '../lib/graph-layout';
import { cn } from '../lib/utils';

/*
 * Both graphs are drawn 1:1 at their container's real width, so text is always its true size and
 * nothing is clipped. Narrow containers get a layout of their own instead of a shrunken wide one.
 */

const MONO = 'var(--font-mono)';
const LINE = 'var(--yastr-graph-edge)';
const ACTIVE = 'var(--yastr-graph-active)';

/** Most nodes the ring layout can hold before boxes touch. */
export const RING_LIMIT = 14;

export const DOMAINS = {
  supply: { label: 'Supply', fill: '#f59e0b' },
  commercial: { label: 'Commercial', fill: '#6366f1' },
  financial: { label: 'Financial', fill: '#10b981' },
  execution: { label: 'Actions', fill: '#f43f5e' },
} as const;

function domainOf(type: string): keyof typeof DOMAINS {
  if (type === 'invoice' || type === 'payment' || type === 'order') return 'financial';
  if (type === 'action') return 'execution';
  if (type === 'product' || type === 'supplier') return 'supply';
  return 'commercial';
}

function truncate(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function GraphNode({
  x,
  y,
  width,
  height,
  selected,
  emphasis = false,
  label,
  onSelect,
  children,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  selected: boolean;
  emphasis?: boolean;
  label: string;
  onSelect: () => void;
  children: ReactNode;
}) {
  function handleKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    onSelect();
  }
  return (
    <g
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={label}
      transform={`translate(${(x - width / 2).toFixed(1)}, ${(y - height / 2).toFixed(1)})`}
      className="yastr-node"
      onClick={onSelect}
      onKeyDown={handleKeyDown}
    >
      <rect
        className={cn('yastr-node-box', selected && 'yastr-node-selected')}
        width={width}
        height={height}
        rx="12"
        fill={selected || emphasis ? 'var(--yastr-graph-node-fill-active)' : 'var(--yastr-graph-node-fill)'}
        stroke={
          selected
            ? 'var(--yastr-graph-node-stroke-selected)'
            : emphasis
              ? 'var(--yastr-graph-node-stroke-emphasis)'
              : 'var(--yastr-graph-node-stroke)'
        }
        strokeWidth={selected ? 1.5 : 1}
      />
      {children}
    </g>
  );
}

function EdgeLabel({ x, y, active, children }: { x: number; y: number; active: boolean; children: string }) {
  return (
    <text
      x={x.toFixed(1)}
      y={y.toFixed(1)}
      textAnchor="middle"
      dominantBaseline="middle"
      fill={active ? 'var(--yastr-graph-label-active)' : 'var(--yastr-graph-label-muted)'}
      fontSize="10"
      fontFamily={MONO}
      // Halo in the card colour keeps the words readable where they cross a line
      stroke="var(--yastr-graph-halo)"
      strokeWidth="4"
      paintOrder="stroke"
    >
      {children}
    </text>
  );
}

/* ------------------------------------------------------------------- Schema */

export function SchemaGraph({
  graph,
  selectedType,
  onSelectType,
}: {
  graph: OntologySchemaGraphPayload;
  selectedType: string | null;
  onSelectType: (type: string) => void;
}) {
  const { ref, width } = useElementWidth<HTMLDivElement>(720);
  const narrow = width < 560;
  const boxW = narrow ? Math.min(112, Math.floor((width - 14) / 3)) : 118;
  const boxH = 48;
  const height = narrow ? 540 : 440;

  const placed = useMemo(() => {
    if (graph.nodes.length === 0) return new Map<string, Point>();
    // Narrow screens swap the axes, so the same map reads top to bottom
    const raw = graph.nodes.map((n) => ({ type: n.type, u: narrow ? n.y : n.x, v: narrow ? n.x : n.y }));
    const us = raw.map((n) => n.u);
    const vs = raw.map((n) => n.v);
    const minU = Math.min(...us);
    const minV = Math.min(...vs);
    const spanU = Math.max(1, Math.max(...us) - minU);
    const spanV = Math.max(1, Math.max(...vs) - minV);
    const padX = boxW / 2 + 2;
    const padY = boxH / 2 + 2;
    const points = raw.map((n) => ({
      type: n.type,
      x: padX + ((n.u - minU) / spanU) * (width - padX * 2),
      y: padY + ((n.v - minV) / spanV) * (height - padY * 2),
    }));
    // Nudge apart any boxes that still touch at this size
    for (let pass = 0; pass < 24; pass++) {
      for (const a of points) {
        for (const b of points) {
          if (a === b) continue;
          const overlapX = boxW + (narrow ? 4 : 14) - Math.abs(a.x - b.x);
          const overlapY = boxH + 18 - Math.abs(a.y - b.y);
          if (overlapX <= 0.5 || overlapY <= 0.5) continue;
          const alongX = narrow ? overlapX <= overlapY : overlapX <= overlapY * 2;
          const axis = alongX ? 'x' : 'y';
          const shift = (alongX ? overlapX : overlapY) / 2;
          const [low, high] = a[axis] <= b[axis] ? [a, b] : [b, a];
          low[axis] -= shift;
          high[axis] += shift;
        }
      }
      for (const p of points) {
        p.x = Math.min(width - padX, Math.max(padX, p.x));
        p.y = Math.min(height - padY, Math.max(padY, p.y));
      }
    }
    return new Map(points.map((p) => [p.type, { x: p.x, y: p.y }]));
  }, [graph.nodes, width, height, boxW, narrow]);

  // Highlighted edges are drawn last so they sit above the rest
  const edges = useMemo(
    () =>
      graph.edges
        .map((edge) => ({ edge, active: selectedType === edge.from || selectedType === edge.to }))
        .sort((a, b) => Number(a.active) - Number(b.active)),
    [graph.edges, selectedType],
  );

  const geometry = useMemo(() => {
    const bounds = { width, height };
    const boxes = new Map<string, Box>();
    for (const [type, p] of placed) boxes.set(type, { ...p, halfW: boxW / 2, halfH: boxH / 2 });
    const routed = edges.flatMap(({ edge, active }) => {
      const from = boxes.get(edge.from);
      const to = boxes.get(edge.to);
      if (!from || !to) return [];
      const others = [...boxes.values()].filter((b) => b !== from && b !== to);
      return [{ edge, active, route: routeEdge(from, to, others, bounds) }];
    });
    // The selected type's edges get the first pick of label spots. A label with no free spot is
    // left out until one of its record types is selected.
    const taken = [...boxes.values()];
    const labels = new Map<string, Point>();
    for (const { edge, active, route } of [...routed].reverse()) {
      if (narrow && !active) continue;
      const spot = placeLabel(route, { halfW: edge.link_type.length * 3 + 5, halfH: 8 }, taken, bounds);
      if (!spot) continue;
      taken.push(spot);
      labels.set(edge.id, spot);
    }
    return { routed, labels };
  }, [edges, placed, width, height, boxW, narrow]);

  return (
    <div ref={ref} className="w-full overflow-hidden">
      <svg width={width} height={height} role="group" aria-label="Record types and how they connect" className="block">
        <defs>
          {[
            { id: 'ontArrow', fill: 'var(--yastr-graph-arrow)' },
            { id: 'ontArrowActive', fill: ACTIVE },
          ].map((m) => (
            <marker
              key={m.id}
              id={m.id}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={m.fill} />
            </marker>
          ))}
        </defs>

        {geometry.routed.map(({ edge, active, route: { start, control, end } }) => (
          <path
            key={edge.id}
            d={`M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`}
            fill="none"
            stroke={active ? ACTIVE : LINE}
            strokeWidth={active ? 1.5 : 1}
            strokeDasharray={active ? '5 4' : undefined}
            className={active ? 'yastr-edge-flow' : undefined}
            markerEnd={active ? 'url(#ontArrowActive)' : 'url(#ontArrow)'}
          />
        ))}

        {graph.nodes.map((node) => {
          const p = placed.get(node.type);
          if (!p) return null;
          const count = `${node.count} ${node.count === 1 ? 'record' : 'records'}`;
          return (
            <GraphNode
              key={node.type}
              x={p.x}
              y={p.y}
              width={boxW}
              height={boxH}
              selected={selectedType === node.type}
              label={`${node.label}, ${count}`}
              onSelect={() => onSelectType(node.type)}
            >
              <circle cx="14" cy="18" r="3.5" fill={DOMAINS[node.domain].fill} />
              <text x="24" y="22" fill="var(--yastr-graph-text-primary)" fontSize="12" fontWeight="600">
                {truncate(node.label, narrow ? 11 : 13)}
              </text>
              <text x="12" y="38" fill="var(--yastr-graph-text-secondary)" fontSize="10.5" fontFamily={MONO}>
                {count}
              </text>
            </GraphNode>
          );
        })}

        {geometry.routed.map(({ edge, active }) => {
          const spot = geometry.labels.get(edge.id);
          return (
            spot && (
              <EdgeLabel key={edge.id} x={spot.x} y={spot.y} active={active}>
                {edge.link_type}
              </EdgeLabel>
            )
          );
        })}
      </svg>
    </div>
  );
}

/* ---------------------------------------------------------------- Traversal */

interface GraphProps {
  traversal: OntologyTraversalPayload;
  selectedNodeId: string;
  onSelectNode: (node: OntologyTraversalNode) => void;
}

export function TraversalGraph(props: GraphProps) {
  const { ref, width } = useElementWidth<HTMLDivElement>(720);
  return (
    <div ref={ref} className="w-full overflow-hidden">
      {width < 620 ? <TraversalTree {...props} width={width} /> : <TraversalRing {...props} width={width} />}
    </div>
  );
}

function NodeText({ node, maxChars, x = 12 }: { node: OntologyTraversalNode; maxChars: number; x?: number }) {
  return (
    <>
      <circle cx={x + 3} cy="16" r="3.5" fill={DOMAINS[domainOf(node.type)].fill} />
      <text x={x + 13} y="20" fill="var(--yastr-graph-text-primary)" fontSize="11.5" fontWeight="600">
        {truncate(node.label, maxChars)}
      </text>
      <text x={x} y="36" fill="var(--yastr-graph-text-secondary)" fontSize="10.5" fontFamily={MONO}>
        {truncate(`${node.type}${node.status ? ` · ${node.status}` : ''}`, maxChars + 1)}
      </text>
    </>
  );
}

function nodeLabel(node: OntologyTraversalNode) {
  return `${node.label}, ${node.type}${node.status ? `, ${node.status}` : ''}`;
}

/** Wide layout: the chosen record in the middle, its connections around it. */
function TraversalRing({ traversal, selectedNodeId, onSelectNode, width }: GraphProps & { width: number }) {
  const height = 480;
  const boxW = 132;
  const boxH = 46;
  const rootW = 188;
  const rootH = 60;
  const cx = width / 2;
  const cy = height / 2;
  const { root } = traversal;

  const outer = traversal.nodes.slice(0, RING_LIMIT);
  const points = new Map<string, Point>([[root.id, { x: cx, y: cy }]]);
  const rx = Math.min(cx - boxW / 2 - 2, outer.length > 8 ? 380 : 320);
  const ry = cy - boxH / 2 - 2;
  outer.forEach((node, i) => {
    const angle = (i / outer.length) * Math.PI * 2 - Math.PI / 2;
    points.set(node.id, { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
  });

  const bounds = { width, height };
  const boxes = new Map<string, Box>();
  for (const [id, p] of points) {
    boxes.set(id, { ...p, halfW: (id === root.id ? rootW : boxW) / 2, halfH: (id === root.id ? rootH : boxH) / 2 });
  }
  const lines = traversal.edges.flatMap((edge) => {
    const from = boxes.get(edge.from_id);
    const to = boxes.get(edge.to_id);
    if (!from || !to) return [];
    const others = [...boxes.values()].filter((b) => b !== from && b !== to);
    return [
      {
        edge,
        // Selecting the centre would light up every line, so only a connected record highlights its own
        active: selectedNodeId !== root.id && (selectedNodeId === edge.from_id || selectedNodeId === edge.to_id),
        route: routeEdge(from, to, others, bounds),
      },
    ];
  });
  const taken = [...boxes.values()];
  const labels = new Map<string, Point>();
  for (const { edge, route } of [...lines].sort((a, b) => Number(b.active) - Number(a.active))) {
    const spot = placeLabel(route, { halfW: edge.link_type.length * 3 + 5, halfH: 8 }, taken, bounds);
    if (!spot) continue;
    taken.push(spot);
    labels.set(edge.id, spot);
  }

  return (
    <svg width={width} height={height} role="group" aria-label={`Records connected to ${root.label}`} className="block">
      {lines.map(({ edge, active, route: { start, control, end } }) => (
        <path
          key={edge.id}
          d={`M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`}
          fill="none"
          stroke={active ? ACTIVE : edge.kind === 'custom' ? 'var(--yastr-graph-edge-custom)' : LINE}
          strokeWidth={active ? 1.5 : 1}
          strokeDasharray={active ? '5 4' : edge.kind === 'custom' ? '2 4' : undefined}
          className={active ? 'yastr-edge-flow' : undefined}
        />
      ))}

      {lines.map(({ edge, active }) => {
        const spot = labels.get(edge.id);
        return (
          spot && (
            <EdgeLabel key={edge.id} x={spot.x} y={spot.y} active={active}>
              {edge.link_type}
            </EdgeLabel>
          )
        );
      })}

      {outer.map((node) => {
        const p = points.get(node.id)!;
        return (
          <GraphNode
            key={node.id}
            x={p.x}
            y={p.y}
            width={boxW}
            height={boxH}
            selected={selectedNodeId === node.id}
            label={nodeLabel(node)}
            onSelect={() => onSelectNode(node)}
          >
            <NodeText node={node} maxChars={16} />
          </GraphNode>
        );
      })}

      <GraphNode
        x={cx}
        y={cy}
        width={rootW}
        height={rootH}
        selected={selectedNodeId === root.id}
        emphasis
        label={nodeLabel(root)}
        onSelect={() => onSelectNode(root)}
      >
        <text x={rootW / 2} y="26" textAnchor="middle" fill="var(--yastr-graph-text-primary)" fontSize="13" fontWeight="600">
          {truncate(root.label, 24)}
        </text>
        <text x={rootW / 2} y="44" textAnchor="middle" fill="var(--yastr-graph-text-secondary)" fontSize="10.5" fontFamily={MONO}>
          {truncate(root.subtitle || root.type, 27)}
        </text>
      </GraphNode>
    </svg>
  );
}

/** Narrow layout: the same records as an indented tree, following the edges out from the root. */
function TraversalTree({ traversal, selectedNodeId, onSelectNode, width }: GraphProps & { width: number }) {
  const { root } = traversal;

  const rows = useMemo(() => {
    const byId = new Map(traversal.nodes.map((n) => [n.id, n]));
    const seen = new Set([root.id]);
    const out: Array<{ node: OntologyTraversalNode; depth: number; parent: number; linkType: string }> = [];
    const walk = (id: string, depth: number, parentRow: number) => {
      for (const edge of traversal.edges) {
        const otherId = edge.from_id === id ? edge.to_id : edge.to_id === id ? edge.from_id : null;
        const node = otherId ? byId.get(otherId) : undefined;
        if (!node || seen.has(node.id)) continue;
        seen.add(node.id);
        out.push({ node, depth, parent: parentRow, linkType: edge.link_type });
        walk(node.id, depth + 1, out.length - 1);
      }
    };
    walk(root.id, 1, -1);
    return out;
  }, [traversal, root.id]);

  const rootH = 54;
  const boxH = 46;
  const rowH = 70;
  const indent = 22;
  const top = (i: number) => rootH + 24 + i * rowH;
  const left = (depth: number) => Math.min(depth, 3) * indent;
  const height = rootH + (rows.length > 0 ? 24 + rows.length * rowH - (rowH - boxH) : 0) + 4;

  return (
    <svg width={width} height={height} role="group" aria-label={`Records connected to ${root.label}`} className="block">
      {rows.map((row, i) => {
        const spineX = left(row.depth - 1) + 10;
        const startY = row.parent < 0 ? rootH + 2 : top(row.parent) + boxH + 1;
        const endY = top(i) + boxH / 2;
        const active = selectedNodeId === row.node.id;
        return (
          <g key={row.node.id}>
            <path
              d={`M ${spineX} ${startY} V ${endY} H ${left(row.depth) - 1}`}
              fill="none"
              stroke={active ? ACTIVE : LINE}
              strokeWidth={active ? 1.5 : 1}
              strokeDasharray={active ? '5 4' : undefined}
              className={active ? 'yastr-edge-flow' : undefined}
            />
            <text x={left(row.depth) + 2} y={top(i) - 7} fill="var(--yastr-graph-label-muted)" fontSize="10" fontFamily={MONO}>
              {row.linkType}
            </text>
          </g>
        );
      })}

      {rows.map((row, i) => {
        const w = width - left(row.depth) - 2;
        return (
          <GraphNode
            key={row.node.id}
            x={left(row.depth) + w / 2}
            y={top(i) + boxH / 2}
            width={w}
            height={boxH}
            selected={selectedNodeId === row.node.id}
            label={nodeLabel(row.node)}
            onSelect={() => onSelectNode(row.node)}
          >
            <NodeText node={row.node} maxChars={Math.floor((w - 40) / 6.4)} />
          </GraphNode>
        );
      })}

      <GraphNode
        x={width / 2}
        y={rootH / 2 + 1}
        width={width - 2}
        height={rootH - 2}
        selected={selectedNodeId === root.id}
        emphasis
        label={nodeLabel(root)}
        onSelect={() => onSelectNode(root)}
      >
        <text x="14" y="23" fill="var(--yastr-graph-text-primary)" fontSize="13" fontWeight="600">
          {truncate(root.label, Math.floor((width - 40) / 7))}
        </text>
        <text x="14" y="40" fill="var(--yastr-graph-text-secondary)" fontSize="10.5" fontFamily={MONO}>
          {truncate(root.subtitle || root.type, Math.floor((width - 40) / 6.4))}
        </text>
      </GraphNode>
    </svg>
  );
}
