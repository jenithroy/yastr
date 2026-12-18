import { useState } from 'react';
import type { ArtworkPattern } from '../data/blogPosts';

const SVG_FONT = '"Helvetica Neue", Helvetica, "Inter", Arial, sans-serif';

interface BlogArtworkProps {
  pattern: ArtworkPattern;
  interactive?: boolean;
  className?: string;
}

/**
 * Clean monochrome Swiss schematic used on Featured Dispatch cards & Article headers.
 * Free of corner text clutter — pure vector geometry + subtle hover interaction.
 */
export function BlogArtworkBanner({ pattern, interactive = true, className = '' }: BlogArtworkProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  if (pattern === 'ontology') {
    const active = (id: string) => hoveredId === id;

    return (
      <div
        className={`relative w-full h-full min-h-[220px] bg-[#080808] overflow-hidden select-none flex items-center justify-center ${className}`}
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.09) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      >
        <svg
          viewBox="0 0 420 240"
          className="w-full h-full block"
          style={{ fontFamily: SVG_FONT }}
          role="img"
          aria-label="Business ontology schematic"
        >
          {/* Structural edges */}
          <g stroke="rgba(255,255,255,0.18)" strokeWidth="1.1">
            <line
              x1="100"
              y1="78"
              x2="210"
              y2="60"
              stroke={active('CLIENT') || active('RULES') ? 'rgba(255,255,255,0.85)' : undefined}
            />
            <line
              x1="210"
              y1="60"
              x2="320"
              y2="78"
              stroke={active('RULES') || active('INVOICE') ? 'rgba(255,255,255,0.85)' : undefined}
            />
            <line
              x1="96"
              y1="94"
              x2="120"
              y2="164"
              stroke={active('CLIENT') || active('ORDER') ? 'rgba(255,255,255,0.85)' : undefined}
            />
            <line
              x1="164"
              y1="178"
              x2="256"
              y2="178"
              stroke={active('ORDER') || active('ACTION') ? 'rgba(255,255,255,0.85)' : undefined}
            />
            <line
              x1="324"
              y1="94"
              x2="300"
              y2="164"
              stroke={active('INVOICE') || active('ACTION') ? 'rgba(255,255,255,0.85)' : undefined}
            />
            <line
              x1="210"
              y1="76"
              x2="282"
              y2="164"
              strokeDasharray="3 4"
              stroke={active('RULES') || active('ACTION') ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.22)'}
            />
          </g>

          {/* Animated pulse dot */}
          <circle r="2.4" fill="#FFFFFF">
            <animateMotion dur="4.6s" repeatCount="indefinite" path="M 100 78 L 210 60 L 320 78 L 300 176" />
          </circle>

          {/* Minimal Ontology Nodes */}
          {[
            { id: 'CLIENT', x: 52, y: 62, w: 88, h: 30 },
            { id: 'RULES', x: 164, y: 44, w: 92, h: 32, highlight: true },
            { id: 'INVOICE', x: 280, y: 62, w: 88, h: 30 },
            { id: 'ORDER', x: 76, y: 162, w: 88, h: 30 },
            { id: 'ACTION', x: 256, y: 162, w: 88, h: 30 },
          ].map((node) => {
            const isHi = active(node.id) || node.highlight;
            return (
              <g
                key={node.id}
                className={interactive ? 'cursor-pointer' : undefined}
                onMouseEnter={() => interactive && setHoveredId(node.id)}
                onMouseLeave={() => interactive && setHoveredId(null)}
              >
                <rect
                  x={node.x}
                  y={node.y}
                  width={node.w}
                  height={node.h}
                  rx="3"
                  fill={active(node.id) ? '#1B1B1B' : '#0A0A0A'}
                  stroke={isHi ? 'rgba(255,255,255,0.88)' : 'rgba(255,255,255,0.30)'}
                  strokeWidth={isHi ? '1.3' : '1'}
                />
                <text
                  x={node.x + node.w / 2}
                  y={node.y + node.h / 2 + 3.5}
                  textAnchor="middle"
                  fill={isHi ? '#FFFFFF' : 'rgba(255,255,255,0.82)'}
                  fontSize="9.5"
                  fontWeight="600"
                  letterSpacing="0.08em"
                >
                  {node.id}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    );
  }

  if (pattern === 'diff') {
    return (
      <div
        className={`relative w-full h-full min-h-[220px] bg-[#080808] p-6 sm:p-8 flex items-center justify-center overflow-hidden ${className}`}
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.09) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      >
        <div className="w-full max-w-[300px] border border-hairline bg-[#050505] p-4 font-mono text-[11px] leading-relaxed space-y-1.5">
          <div className="text-muted pb-1 border-b border-hairline/70 flex justify-between">
            <span>overdue_invoices</span>
            <span className="text-white">v1.4 → v1.5</span>
          </div>
          <div className="text-white/45 pt-1">- chase_after_days: 7</div>
          <div className="text-white">+ chase_after_days: 10</div>
          <div className="text-white">+ attach_statement: true</div>
        </div>
      </div>
    );
  }

  if (pattern === 'curve') {
    return (
      <div
        className={`relative w-full h-full min-h-[220px] bg-[#080808] p-6 sm:p-8 flex items-center justify-center overflow-hidden ${className}`}
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.09) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      >
        <svg
          viewBox="0 0 340 130"
          className="w-full h-36 block"
          style={{ fontFamily: SVG_FONT }}
          role="img"
          aria-label="Recovery curve"
        >
          <line x1="20" y1="108" x2="320" y2="108" stroke="#262626" strokeWidth="1" />
          <line x1="20" y1="68" x2="320" y2="68" stroke="#262626" strokeDasharray="3 4" strokeWidth="1" />
          <line x1="20" y1="28" x2="320" y2="28" stroke="#262626" strokeDasharray="3 4" strokeWidth="1" />
          <polyline
            fill="none"
            stroke="rgba(255,255,255,0.28)"
            strokeWidth="1.1"
            strokeDasharray="3 3"
            points="20,98 80,94 140,88 200,82 260,76 320,70"
          />
          <polyline
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.6"
            points="20,98 80,86 140,72 200,50 260,34 320,22"
          />
          <circle cx="200" cy="50" r="2.8" fill="#FFFFFF" />
          <circle cx="320" cy="22" r="3.2" fill="#FFFFFF" />
        </svg>
      </div>
    );
  }

  return (
    <div
      className={`relative w-full h-full min-h-[220px] bg-[#080808] p-6 sm:p-8 flex items-center justify-center overflow-hidden ${className}`}
      style={{
        backgroundImage: 'radial-gradient(rgba(255,255,255,0.09) 1px, transparent 1px)',
        backgroundSize: '20px 20px',
      }}
    >
      <svg
        viewBox="0 0 340 130"
        className="w-full h-36 block"
        style={{ fontFamily: SVG_FONT }}
        role="img"
        aria-label="Identity crosswalk"
      >
        <rect x="16" y="18" width="88" height="24" rx="2" fill="#0A0A0A" stroke="rgba(255,255,255,0.32)" />
        <text x="60" y="33" textAnchor="middle" fill="#D4D4D4" fontSize="8.5">SAGE</text>

        <rect x="16" y="53" width="88" height="24" rx="2" fill="#0A0A0A" stroke="rgba(255,255,255,0.32)" />
        <text x="60" y="68" textAnchor="middle" fill="#D4D4D4" fontSize="8.5">CSV EXPORT</text>

        <rect x="16" y="88" width="88" height="24" rx="2" fill="#0A0A0A" stroke="rgba(255,255,255,0.32)" />
        <text x="60" y="103" textAnchor="middle" fill="#D4D4D4" fontSize="8.5">CRM</text>

        <path d="M 104 30 L 196 65 M 104 65 L 196 65 M 104 100 L 196 65" stroke="rgba(255,255,255,0.4)" strokeWidth="1" />

        <rect x="196" y="47" width="128" height="36" rx="3" fill="#121212" stroke="#FFFFFF" strokeWidth="1.2" />
        <text x="260" y="69" textAnchor="middle" fill="#FFFFFF" fontSize="9.5" fontWeight="600" letterSpacing="0.06em">
          GOLDEN_ID
        </text>
      </svg>
    </div>
  );
}

/**
 * Compact 84x54px monochrome schematic thumbnail with uniform 1px hairline stroke weight.
 */
export function BlogArtworkThumb({ pattern }: { pattern: ArtworkPattern }) {
  return (
    <div
      className="w-[84px] h-[54px] shrink-0 border border-hairline bg-[#080808] flex items-center justify-center overflow-hidden"
      style={{
        backgroundImage: 'radial-gradient(rgba(255,255,255,0.10) 1px, transparent 1px)',
        backgroundSize: '10px 10px',
      }}
      aria-hidden="true"
    >
      {pattern === 'ontology' && (
        <svg viewBox="0 0 84 54" className="w-full h-full">
          <line x1="20" y1="18" x2="44" y2="14" stroke="rgba(255,255,255,0.4)" strokeWidth="1" />
          <line x1="44" y1="14" x2="66" y2="24" stroke="rgba(255,255,255,0.75)" strokeWidth="1" />
          <line x1="20" y1="18" x2="32" y2="38" stroke="rgba(255,255,255,0.3)" strokeWidth="1" />
          <line x1="32" y1="38" x2="62" y2="38" stroke="rgba(255,255,255,0.5)" strokeWidth="1" />
          <rect x="12" y="13" width="16" height="10" rx="1.5" fill="#0A0A0A" stroke="rgba(255,255,255,0.6)" />
          <rect x="36" y="9" width="16" height="10" rx="1.5" fill="#181818" stroke="#FFFFFF" />
          <rect x="58" y="19" width="16" height="10" rx="1.5" fill="#0A0A0A" stroke="rgba(255,255,255,0.6)" />
          <rect x="24" y="33" width="16" height="10" rx="1.5" fill="#0A0A0A" stroke="rgba(255,255,255,0.45)" />
          <rect x="54" y="33" width="16" height="10" rx="1.5" fill="#0A0A0A" stroke="rgba(255,255,255,0.7)" />
        </svg>
      )}
      {pattern === 'diff' && (
        <svg viewBox="0 0 84 54" className="w-full h-full">
          <rect x="10" y="9" width="64" height="36" rx="1.5" fill="#0A0A0A" stroke="rgba(255,255,255,0.35)" strokeWidth="1" />
          <line x1="16" y1="17" x2="20" y2="17" stroke="rgba(255,255,255,0.4)" strokeWidth="1" />
          <line x1="24" y1="17" x2="54" y2="17" stroke="rgba(255,255,255,0.3)" strokeWidth="1" />
          <line x1="16" y1="27" x2="20" y2="27" stroke="#FFFFFF" strokeWidth="1.1" />
          <line x1="18" y1="25" x2="18" y2="29" stroke="#FFFFFF" strokeWidth="1.1" />
          <line x1="24" y1="27" x2="66" y2="27" stroke="#FFFFFF" strokeWidth="1.1" />
          <line x1="16" y1="36" x2="20" y2="36" stroke="#FFFFFF" strokeWidth="1.1" />
          <line x1="18" y1="34" x2="18" y2="38" stroke="#FFFFFF" strokeWidth="1.1" />
          <line x1="24" y1="36" x2="58" y2="36" stroke="rgba(255,255,255,0.75)" strokeWidth="1.1" />
        </svg>
      )}
      {pattern === 'curve' && (
        <svg viewBox="0 0 84 54" className="w-full h-full">
          <line x1="8" y1="42" x2="76" y2="42" stroke="#262626" strokeWidth="1" />
          <polyline
            fill="none"
            stroke="rgba(255,255,255,0.28)"
            strokeWidth="1"
            strokeDasharray="2 2"
            points="8,40 24,38 40,35 56,31 74,28"
          />
          <polyline
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.25"
            points="8,40 24,35 40,28 56,19 74,12"
          />
          <circle cx="74" cy="12" r="2" fill="#FFFFFF" />
        </svg>
      )}
      {pattern === 'blueprint' && (
        <svg viewBox="0 0 84 54" className="w-full h-full">
          <rect x="8" y="11" width="22" height="8" rx="1" fill="#0A0A0A" stroke="rgba(255,255,255,0.45)" />
          <rect x="8" y="23" width="22" height="8" rx="1" fill="#0A0A0A" stroke="rgba(255,255,255,0.45)" />
          <rect x="8" y="35" width="22" height="8" rx="1" fill="#0A0A0A" stroke="rgba(255,255,255,0.45)" />
          <path d="M 30 15 L 48 27 M 30 27 L 48 27 M 30 39 L 48 27" stroke="rgba(255,255,255,0.5)" strokeWidth="1" />
          <rect x="48" y="19" width="28" height="16" rx="1.5" fill="#141414" stroke="#FFFFFF" />
        </svg>
      )}
    </div>
  );
}
