import { useEffect, useRef } from 'react';

interface GraphNode {
  x: number;
  y: number;
  baseX: number;
  baseY: number;
  phase: number;
  label: string;
}

const GRAPH_LABELS = [
  'CLIENT',
  'INVOICE',
  'RULES',
  'ORDER',
  'WORKFLOW',
  'TEAM',
  'JOB',
  'LEDGER',
] as const;

/**
 * Quiet atmospheric wireframe ontology canvas for the Blog hero header.
 * Keeps contrast low (~15% white) with a radial fade mask so editorial typography remains crisp.
 */
export function BlogHeroGraph() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const context = canvasEl.getContext('2d');
    if (!context) return;
    const canvas = canvasEl;
    const ctx = context;

    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let nodes: GraphNode[] = [];
    let edges: Array<[number, number]> = [];
    let pulses: Array<{ edgeIdx: number; t: number; speed: number }> = [];
    let time = 0;
    let rafId = 0;

    function setup() {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const coords: Array<[number, number]> = [
        [0.12, 0.28],
        [0.24, 0.72],
        [0.36, 0.22],
        [0.48, 0.78],
        [0.64, 0.24],
        [0.76, 0.74],
        [0.88, 0.3],
        [0.52, 0.44],
      ];

      nodes = coords.map(([rx, ry], idx) => {
        const x = rx * width;
        const y = ry * height;
        return {
          x,
          y,
          baseX: x,
          baseY: y,
          phase: idx * 0.9,
          label: GRAPH_LABELS[idx] ?? 'NODE',
        };
      });

      edges = [
        [0, 1],
        [0, 2],
        [1, 3],
        [2, 7],
        [3, 7],
        [7, 4],
        [7, 5],
        [4, 6],
        [5, 6],
        [2, 4],
      ];

      pulses = [
        { edgeIdx: 1, t: 0.2, speed: 0.005 },
        { edgeIdx: 5, t: 0.65, speed: 0.0045 },
        { edgeIdx: 7, t: 0.4, speed: 0.0055 },
      ];
    }

    function render() {
      time += 0.012;
      ctx.clearRect(0, 0, width, height);

      for (const n of nodes) {
        n.x = n.baseX + Math.sin(time + n.phase) * 6;
        n.y = n.baseY + Math.cos(time * 0.8 + n.phase) * 5;
      }

      // Wireframe edges
      ctx.lineWidth = 1;
      for (const [ia, ib] of edges) {
        const a = nodes[ia];
        const b = nodes[ib];
        if (!a || !b) continue;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }

      // Quiet signal pulses
      for (const p of pulses) {
        p.t += p.speed;
        if (p.t >= 1) {
          p.t = 0;
          p.edgeIdx = (p.edgeIdx + 3) % edges.length;
        }
        const edge = edges[p.edgeIdx];
        if (!edge) continue;
        const a = nodes[edge[0]];
        const b = nodes[edge[1]];
        if (!a || !b) continue;
        const px = a.x + (b.x - a.x) * p.t;
        const py = a.y + (b.y - a.y) * p.t;

        ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
        ctx.beginPath();
        ctx.arc(px, py, 2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Minimal wireframe node tags
      ctx.font = '500 8.5px "Helvetica Neue", Helvetica, Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (const n of nodes) {
        const w = 58;
        const h = 20;
        ctx.fillStyle = 'rgba(10, 10, 10, 0.72)';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.fillRect(n.x - w * 0.5, n.y - h * 0.5, w, h);
        ctx.strokeRect(n.x - w * 0.5, n.y - h * 0.5, w, h);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
        ctx.fillText(n.label, n.x, n.y + 0.5);
      }

      rafId = requestAnimationFrame(render);
    }

    setup();
    rafId = requestAnimationFrame(render);
    window.addEventListener('resize', setup);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', setup);
    };
  }, []);

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{
        maskImage: 'radial-gradient(ellipse 80% 78% at 50% 45%, rgba(0,0,0,0.85) 20%, transparent 92%)',
        WebkitMaskImage:
          'radial-gradient(ellipse 80% 78% at 50% 45%, rgba(0,0,0,0.85) 20%, transparent 92%)',
      }}
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="block w-full h-full" />
    </div>
  );
}
