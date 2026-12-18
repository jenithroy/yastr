import { useEffect, useRef } from 'react';

interface GraphNode {
  x: number;
  y: number;
  baseX: number;
  baseY: number;
  phase: number;
  label: string;
}

const GRAPH_LABELS = ['CLIENT', 'INVOICE', 'RULES', 'ORDER', 'WORKFLOW', 'ACTION'] as const;

/**
 * Quiet wireframe ontology graph placed strictly in the outer left/right wings
 * so the centered title, subtitle, and filter tabs sit on clean obsidian space.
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

      // Left wing (0.06–0.21) and Right wing (0.79–0.94); center 0.25–0.75 stays clear
      const coords: Array<[number, number]> = [
        [0.08, 0.3],
        [0.19, 0.22],
        [0.14, 0.72],
        [0.81, 0.24],
        [0.92, 0.34],
        [0.86, 0.74],
      ];

      nodes = coords.map(([rx, ry], idx) => {
        const x = rx * width;
        const y = ry * height;
        return {
          x,
          y,
          baseX: x,
          baseY: y,
          phase: idx * 1.1,
          label: GRAPH_LABELS[idx] ?? 'NODE',
        };
      });

      edges = [
        [0, 1],
        [0, 2],
        [1, 2],
        [3, 4],
        [3, 5],
        [4, 5],
      ];

      pulses = [
        { edgeIdx: 0, t: 0.2, speed: 0.005 },
        { edgeIdx: 4, t: 0.6, speed: 0.0045 },
      ];
    }

    function render() {
      time += 0.012;
      ctx.clearRect(0, 0, width, height);

      // Hide wing graph on narrow mobile screens so text stays pure
      if (width < 768) {
        rafId = requestAnimationFrame(render);
        return;
      }

      for (const n of nodes) {
        n.x = n.baseX + Math.sin(time + n.phase) * 5;
        n.y = n.baseY + Math.cos(time * 0.8 + n.phase) * 4;
      }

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

      for (const p of pulses) {
        p.t += p.speed;
        if (p.t >= 1) {
          p.t = 0;
          p.edgeIdx = (p.edgeIdx + 1) % edges.length;
        }
        const edge = edges[p.edgeIdx];
        if (!edge) continue;
        const a = nodes[edge[0]];
        const b = nodes[edge[1]];
        if (!a || !b) continue;
        const px = a.x + (b.x - a.x) * p.t;
        const py = a.y + (b.y - a.y) * p.t;

        ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.beginPath();
        ctx.arc(px, py, 2, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.font = '500 8.5px "Helvetica Neue", Helvetica, Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (const n of nodes) {
        const w = 62;
        const h = 22;
        ctx.fillStyle = 'rgba(10, 10, 10, 0.75)';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.fillRect(n.x - w * 0.5, n.y - h * 0.5, w, h);
        ctx.strokeRect(n.x - w * 0.5, n.y - h * 0.5, w, h);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.30)';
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
        maskImage:
          'linear-gradient(to right, transparent 0%, rgba(0,0,0,0.9) 12%, rgba(0,0,0,0.9) 24%, transparent 32%, transparent 68%, rgba(0,0,0,0.9) 76%, rgba(0,0,0,0.9) 88%, transparent 100%)',
        WebkitMaskImage:
          'linear-gradient(to right, transparent 0%, rgba(0,0,0,0.9) 12%, rgba(0,0,0,0.9) 24%, transparent 32%, transparent 68%, rgba(0,0,0,0.9) 76%, rgba(0,0,0,0.9) 88%, transparent 100%)',
      }}
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="block w-full h-full" />
    </div>
  );
}
