import { useState } from 'react';
import type { ArtworkPattern } from '../data/blogPosts';

const SVG_FONT = '"Helvetica Neue", Helvetica, "Inter", Arial, sans-serif';

interface BlogArtworkProps {
  pattern: ArtworkPattern;
  interactive?: boolean;
  className?: string;
}

/**
 * Interactive monochrome Swiss schematic used on Featured Dispatch cards & Article headers.
 * Uses explicit Helvetica/Inter SVG typography, balanced geometry, and subtle animated pulse flow.
 */
export function BlogArtworkBanner({ pattern, interactive = true, className = '' }: BlogArtworkProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  if (pattern === 'ontology') {
    const active = (id: string) => hoveredId === id;
    const edgeLabels = [
      { id: 'CLIENT-RULES', x: 140, y: 66, text: 'VERIFIES', show: active('CLIENT') || active('RULES') },
      { id: 'RULES-INVOICE', x: 280, y: 68, text: 'GOVERNS', show: active('RULES') || active('INVOICE') },
      { id: 'CLIENT-ORDER', x: 86, y: 128, text: 'PLACES', show: active('CLIENT') || active('ORDER') },
      { id: 'INVOICE-ACTION', x: 332, y: 128, text: 'TRIGGERS', show: active('INVOICE') || active('ACTION') },
      { id: 'ORDER-ACTION', x: 210, y: 178, text: 'ATTRIBUTED', show: active('ORDER') || active('ACTION') },
    ];

    return (
      <div
        className={`relative w-full h-full min-h-[230px] bg-[#080808] overflow-hidden select-none ${className}`}
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.10) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      >
        <div className="absolute top-3 left-4 font-mono text-[9.5px] tracking-[0.14em] text-muted uppercase">
          {hoveredId ? `NODE // ${hoveredId} SELECTED` : 'ONTOLOGY // LIVE SCHEMA V2.4'}
        </div>
        <div className="absolute top-3 right-4 font-mono text-[9.5px] tracking-[0.14em] text-white/75 uppercase">
          COMPILE →
        </div>

        <svg
          viewBox="0 0 420 250"
          className="w-full h-full block"
          style={{ fontFamily: SVG_FONT }}
          role="img"
          aria-label="Business ontology schematic"
        >
          {/* Base structural edges */}
          <g stroke="rgba(255,255,255,0.20)" strokeWidth="1.1">
            <line
              x1="92"
              y1="82"
              x2="210"
              y2="64"
              stroke={active('CLIENT') || active('RULES') ? 'rgba(255,255,255,0.85)' : undefined}
            />
            <line
              x1="210"
              y1="64"
              x2="328"
              y2="82"
              stroke={active('RULES') || active('INVOICE') ? 'rgba(255,255,255,0.85)' : undefined}
            />
            <line
              x1="88"
              y1="98"
              x2="112"
              y2="162"
              stroke={active('CLIENT') || active('ORDER') ? 'rgba(255,255,255,0.85)' : undefined}
            />
            <line
              x1="154"
              y1="180"
              x2="262"
              y2="180"
              stroke={active('ORDER') || active('ACTION') ? 'rgba(255,255,255,0.85)' : undefined}
            />
            <line
              x1="332"
              y1="98"
              x2="308"
              y2="162"
              stroke={active('INVOICE') || active('ACTION') ? 'rgba(255,255,255,0.85)' : undefined}
            />
            <line
              x1="210"
              y1="82"
              x2="286"
              y2="162"
              strokeDasharray="3 4"
              stroke={active('RULES') || active('ACTION') ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.26)'}
            />
          </g>

          {/* Animated pulse loop: CLIENT -> RULES -> INVOICE -> ACTION */}
          <path
            id="ontology-signal-path"
            d="M 92 82 L 210 64 L 328 82 L 308 176"
            fill="none"
            stroke="rgba(255,255,255,0.45)"
            strokeWidth="1"
            strokeDasharray="4 10"
            className="schematic-flow"
          />

          {/* Self-improving feedback arc */}
          <path
            d="M 326 162 C 378 130, 356 26, 258 46"
            fill="none"
            stroke="rgba(255,255,255,0.34)"
            strokeDasharray="3 4"
            strokeWidth="1"
            className="schematic-flow"
          />
          <polygon points="258,46 264,42 264,50" fill="rgba(255,255,255,0.55)" />

          {/* Animated signal dot */}
          <circle r="2.6" fill="#FFFFFF">
            <animateMotion dur="4.2s" repeatCount="indefinite" path="M 92 82 L 210 64 L 328 82 L 308 176" />
          </circle>

          {/* Hover edge labels */}
          {edgeLabels.map(
            (lbl) =>
              lbl.show && (
                <g key={lbl.id}>
                  <rect
                    x={lbl.x - 24}
                    y={lbl.y - 7}
                    width="48"
                    height="14"
                    fill="#050505"
                    stroke="rgba(255,255,255,0.35)"
                    strokeWidth="0.8"
                  />
                  <text
                    x={lbl.x}
                    y={lbl.y + 2.5}
                    textAnchor="middle"
                    fill="#FFFFFF"
                    fontSize="7"
                    fontWeight="600"
                    letterSpacing="0.08em"
                  >
                    {lbl.text}
                  </text>
                </g>
              ),
          )}

          {/* Ontology Nodes */}
          {[
            { id: 'CLIENT', x: 42, y: 64, w: 92, h: 34, sub: 'cust_01J9' },
            { id: 'RULES', x: 162, y: 46, w: 96, h: 36, sub: 'v1.4 → v1.5', highlight: true },
            { id: 'INVOICE', x: 286, y: 64, w: 92, h: 34, sub: '£7,350' },
            { id: 'ORDER', x: 66, y: 162, w: 92, h: 34, sub: '14d gap' },
            { id: 'ACTION', x: 262, y: 162, w: 96, h: 34, sub: 'APPROVED' },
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
                  stroke={isHi ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.34)'}
                  strokeWidth={isHi ? '1.3' : '1'}
                />
                <text
                  x={node.x + node.w / 2}
                  y={node.y + 15}
                  textAnchor="middle"
                  fill="#FFFFFF"
                  fontSize="9.5"
                  fontWeight="600"
                  letterSpacing="0.06em"
                >
                  {node.id}
                </text>
                <text
                  x={node.x + node.w / 2}
                  y={node.y + 26.5}
                  textAnchor="middle"
                  fill="rgba(163,163,163,0.9)"
                  fontSize="7.5"
                  letterSpacing="0.02em"
                >
                  {node.sub}
                </text>
              </g>
            );
          })}
        </svg>

        <div className="absolute bottom-3 left-4 right-4 flex items-center justify-between font-mono text-[9px] tracking-[0.12em] text-muted uppercase">
          <span>01 // BUSINESS-AS-CODE</span>
          <span>HOVER NODES TO INSPECT</span>
        </div>
      </div>
    );
  }

  if (pattern === 'diff') {
    return (
      <div
        className={`relative w-full h-full min-h-[230px] bg-[#080808] p-5 flex flex-col justify-between overflow-hidden ${className}`}
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.09) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      >
        <div className="flex items-center justify-between font-mono text-[9.5px] tracking-[0.14em] text-muted uppercase">
          <span>RULE PROPOSAL // PR #142</span>
          <span className="text-white">v1.4 → v1.5</span>
        </div>
        <div className="my-4 border border-hairline bg-[#050505] p-3.5 font-mono text-[11px] leading-relaxed space-y-1">
          <div className="text-muted">playbook: &quot;overdue_invoices&quot;</div>
          <div className="text-white/50">- chase_after_days: 7</div>
          <div className="text-white bg-white/10 px-1.5 -mx-1.5">+ chase_after_days: 10</div>
          <div className="text-white bg-white/10 px-1.5 -mx-1.5">+ attach_statement: true</div>
          <div className="text-subtext pt-1 border-t border-hairline/70 mt-2">
            OUTCOME // -3.2D TIME TO PAY
          </div>
        </div>
        <div className="font-mono text-[9px] tracking-[0.12em] text-muted uppercase flex justify-between">
          <span>OWNER APPROVAL REQUIRED</span>
          <span>ROLLBACK READY</span>
        </div>
      </div>
    );
  }

  if (pattern === 'curve') {
    return (
      <div
        className={`relative w-full h-full min-h-[230px] bg-[#080808] p-5 flex flex-col justify-between overflow-hidden ${className}`}
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.09) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      >
        <div className="flex items-center justify-between font-mono text-[9.5px] tracking-[0.14em] text-muted uppercase">
          <span>OLAP + OLTP PIPELINE</span>
          <span className="text-white">VERIFIED £</span>
        </div>
        <svg
          viewBox="0 0 360 120"
          className="w-full h-28 block"
          style={{ fontFamily: SVG_FONT }}
          role="img"
          aria-label="Recovery curve"
        >
          <line x1="16" y1="100" x2="344" y2="100" stroke="#262626" strokeWidth="1" />
          <line x1="16" y1="60" x2="344" y2="60" stroke="#262626" strokeDasharray="3 4" strokeWidth="1" />
          <line x1="16" y1="20" x2="344" y2="20" stroke="#262626" strokeDasharray="3 4" strokeWidth="1" />
          <polyline
            fill="none"
            stroke="rgba(255,255,255,0.3)"
            strokeWidth="1.2"
            strokeDasharray="3 3"
            points="16,92 84,88 152,82 220,76 288,70 344,64"
          />
          <polyline
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.75"
            points="16,92 84,80 152,66 220,44 288,28 344,16"
          />
          <circle cx="220" cy="44" r="3" fill="#FFFFFF" />
          <circle cx="344" cy="16" r="3.5" fill="#FFFFFF" />
        </svg>
        <div className="font-mono text-[9px] tracking-[0.12em] text-muted uppercase flex justify-between">
          <span>DUCKDB PARQUET</span>
          <span>CLOUDFLARE D1</span>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative w-full h-full min-h-[230px] bg-[#080808] p-5 flex flex-col justify-between overflow-hidden ${className}`}
      style={{
        backgroundImage: 'radial-gradient(rgba(255,255,255,0.09) 1px, transparent 1px)',
        backgroundSize: '20px 20px',
      }}
    >
      <div className="flex items-center justify-between font-mono text-[9.5px] tracking-[0.14em] text-muted uppercase">
        <span>CROSSWALK // ENTITY RESOLUTION</span>
        <span className="text-white">IMMUTABLE ID</span>
      </div>
      <svg
        viewBox="0 0 360 120"
        className="w-full h-28 block"
        style={{ fontFamily: SVG_FONT }}
        role="img"
        aria-label="Identity crosswalk"
      >
        <rect x="14" y="16" width="96" height="24" rx="2" fill="#0A0A0A" stroke="rgba(255,255,255,0.35)" />
        <text x="62" y="31" textAnchor="middle" fill="#D4D4D4" fontSize="8.5">SAGE // OAK-01</text>

        <rect x="14" y="48" width="96" height="24" rx="2" fill="#0A0A0A" stroke="rgba(255,255,255,0.35)" />
        <text x="62" y="63" textAnchor="middle" fill="#D4D4D4" fontSize="8.5">CSV // OAKWOOD</text>

        <rect x="14" y="80" width="96" height="24" rx="2" fill="#0A0A0A" stroke="rgba(255,255,255,0.35)" />
        <text x="62" y="95" textAnchor="middle" fill="#D4D4D4" fontSize="8.5">CRM // REP_A</text>

        <path d="M 110 28 L 195 60 M 110 60 L 195 60 M 110 92 L 195 60" stroke="rgba(255,255,255,0.45)" strokeWidth="1" />

        <rect x="195" y="40" width="150" height="40" rx="3" fill="#121212" stroke="#FFFFFF" strokeWidth="1.2" />
        <text x="270" y="57" textAnchor="middle" fill="#FFFFFF" fontSize="9.5" fontWeight="600">GOLDEN_ID</text>
        <text x="270" y="70" textAnchor="middle" fill="#A3A3A3" fontSize="8">cust_01J9OAKWOOD</text>
      </svg>
      <div className="font-mono text-[9px] tracking-[0.12em] text-muted uppercase flex justify-between">
        <span>DQ CIRCUIT BREAKER</span>
        <span>ZERO DUPLICATES</span>
      </div>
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
