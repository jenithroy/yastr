import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const FONT_STACK = '"Helvetica Neue", Helvetica, "Inter", Arial, sans-serif';
const TURNSTILE_SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY?.trim() || '';

interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: 'light' | 'dark' | 'auto';
      appearance?: 'always' | 'execute' | 'interaction-only';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    },
  ): string;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

type NodeId = 'CLIENT' | 'TEAM' | 'RULES' | 'WORKFLOW' | 'INVOICE' | 'JOB';

interface Scenario {
  inputLabel: string;
  path: readonly [NodeId, NodeId, NodeId];
  codeCall: string;
  outcomeIdx: number;
}

interface OutcomeState {
  label: string;
  shortLabel: string;
  glow: number;
  checkProgress: number;
}

interface OutcomeCard extends OutcomeState {
  idx: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface OntologyNode {
  id: NodeId;
  x: number;
  y: number;
  w: number;
  h: number;
  meta: string;
  glow: number;
}

interface OntologyEdge {
  from: NodeId;
  to: NodeId;
  label: string;
  a: OntologyNode;
  b: OntologyNode;
  glow: number;
}

interface InputPill {
  scenario: Scenario;
  t: number;
  speed: number;
  x0: number;
  y0: number;
  cp1x: number;
  cp1y: number;
  cp2x: number;
  cp2y: number;
  x3: number;
  y3: number;
}

interface BurstParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  alpha: number;
  size: number;
}

interface ActiveTraversal {
  scenario: Scenario;
  step: number;
  t: number;
  speed: number;
  codeShown: boolean;
}

interface FloatingCode {
  text: string;
  x: number;
  y: number;
  alpha: number;
  vy: number;
}

interface FeedbackArc {
  t: number;
  speed: number;
  label: string;
}

interface Ripple {
  x: number;
  y: number;
  r: number;
  maxR: number;
  alpha: number;
}

interface CanvasLayout {
  isCompact: boolean;
  padX: number;
  headerBottomY: number;
  topSafeY: number;
  usableH: number;
  stage1End: number;
  stage2End: number;
  s2Left: number;
  s2Right: number;
  s2CenterY: number;
  outcomeCards: OutcomeCard[];
}

const SCENARIOS: readonly Scenario[] = [
  {
    inputLabel: 'Email · Late Invoice',
    path: ['INVOICE', 'RULES', 'CLIENT'],
    codeCall: 'invoice.followUp()',
    outcomeIdx: 0,
  },
  {
    inputLabel: 'Chat · Crew Delayed',
    path: ['TEAM', 'WORKFLOW', 'JOB'],
    codeCall: 'team.reroute()',
    outcomeIdx: 1,
  },
  {
    inputLabel: 'Call · New Lead',
    path: ['CLIENT', 'WORKFLOW', 'JOB'],
    codeCall: 'lead.qualify()',
    outcomeIdx: 2,
  },
  {
    inputLabel: 'PDF · Supplier Quote',
    path: ['JOB', 'RULES', 'INVOICE'],
    codeCall: 'quote.approve()',
    outcomeIdx: 3,
  },
  {
    inputLabel: 'Sheet · Staff Rota',
    path: ['TEAM', 'RULES', 'WORKFLOW'],
    codeCall: 'rota.balance()',
    outcomeIdx: 1,
  },
];

const LEARNINGS: readonly string[] = [
  'LEARNED: FASTER FOLLOW-UP',
  'RULE OPTIMIZED · +8% SPEED',
  'BOTTLENECK REMOVED',
  'AUTO-UPGRADED WORKFLOW',
];

const EDGE_DEFS: ReadonlyArray<{ from: NodeId; to: NodeId; label: string }> = [
  { from: 'CLIENT', to: 'JOB', label: 'REQUESTS' },
  { from: 'CLIENT', to: 'INVOICE', label: 'BILLS' },
  { from: 'JOB', to: 'INVOICE', label: 'GENERATES' },
  { from: 'JOB', to: 'WORKFLOW', label: 'TRIGGERS' },
  { from: 'TEAM', to: 'JOB', label: 'ASSIGNED_TO' },
  { from: 'TEAM', to: 'WORKFLOW', label: 'EXECUTES' },
  { from: 'RULES', to: 'INVOICE', label: 'GOVERNS' },
  { from: 'RULES', to: 'WORKFLOW', label: 'UPDATES' },
  { from: 'RULES', to: 'CLIENT', label: 'NOTIFIES' },
  { from: 'RULES', to: 'JOB', label: 'OPTIMIZES' },
  { from: 'RULES', to: 'TEAM', label: 'ROUTES' },
];

export function LandingPage() {
  const [modalSection, setModalSection] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | undefined>(undefined);

  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const triggerCompilerWaveRef = useRef<(() => void) | null>(null);

  // Keep page title synced to the landing page
  useEffect(() => {
    document.title = 'yastr — Turning Businesses into code';
  }, []);

  // Optional Cloudflare Turnstile widget (active when VITE_TURNSTILE_SITE_KEY is set)
  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !turnstileContainerRef.current || confirmed) return;

    let cancelled = false;
    const mountWidget = () => {
      if (cancelled || !window.turnstile || !turnstileContainerRef.current) return;
      if (turnstileWidgetIdRef.current !== null) return;
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileContainerRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: 'dark',
        appearance: 'interaction-only',
        callback: (token) => setTurnstileToken(token),
        'expired-callback': () => setTurnstileToken(undefined),
        'error-callback': () => setTurnstileToken(undefined),
      });
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]',
      );
      if (existingScript) {
        existingScript.addEventListener('load', mountWidget);
      } else {
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.addEventListener('load', mountWidget);
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (window.turnstile && turnstileWidgetIdRef.current !== null) {
        window.turnstile.remove(turnstileWidgetIdRef.current);
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [confirmed]);

  // Close modal on Escape
  useEffect(() => {
    if (!modalSection) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModalSection(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [modalSection]);

  // Full-width 60fps monochrome business ontology canvas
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

    const mouse = { x: -9999, y: -9999, active: false };
    let hoveredNodeId: NodeId | null = null;

  const outcomes: Array<{ label: string; shortLabel: string; glow: number; checkProgress: number }> = [
      { label: 'Invoice chased automatically', shortLabel: 'Invoice chased', glow: 0, checkProgress: 0 },
      { label: 'Schedule re-balanced', shortLabel: 'Re-scheduled', glow: 0, checkProgress: 0 },
      { label: 'Client updated in 2s', shortLabel: 'Client updated', glow: 0, checkProgress: 0 },
      { label: 'Margin optimized', shortLabel: 'Margin lifted', glow: 0, checkProgress: 0 },
    ];

    let layout: CanvasLayout = {
      isCompact: false,
      padX: 32,
      headerBottomY: 300,
      topSafeY: 64,
      usableH: 200,
      stage1End: 200,
      stage2End: 600,
      s2Left: 226,
      s2Right: 574,
      s2CenterY: 168,
      outcomeCards: [],
    };
    let nodes: Partial<Record<NodeId, OntologyNode>> = {};
    let nodeList: OntologyNode[] = [];
    let edges: OntologyEdge[] = [];

    const inputPills: InputPill[] = [];
    const burstParticles: BurstParticle[] = [];
    const activeTraversals: ActiveTraversal[] = [];
    const floatingCodes: FloatingCode[] = [];
    const feedbackArcs: FeedbackArc[] = [];
    const ripples: Ripple[] = [];

    let rulesMinorVersion = 4; // Starts at v1.4 -> v1.5 -> v1.6...
    let scannerFlash = 0;
    let scenarioCursor = 0;
    let learningCursor = 0;
    let lastAutoSpawn = 0;
    let time = 0;
    let rafId = 0;

    function computeLayout() {
      const isMobile = width < 640;
      const isCompact = width < 960;
      const padX = isMobile ? 12 : isCompact ? 18 : 32;
      const headerBottomY = height - 14;
      const topSafeY = isMobile ? 44 : isCompact ? 50 : 64;
      const usableH = Math.max(140, headerBottomY - topSafeY - 18);

      const stage1End = width * (isMobile ? 0.22 : 0.26);
      const stage2End = width * (isMobile ? 0.64 : 0.72);

      const s2Left = stage1End + (isMobile ? 10 : isCompact ? 16 : 26);
      const s2Right = stage2End - (isMobile ? 10 : isCompact ? 16 : 26);
      const s2W = Math.max(110, s2Right - s2Left);
      const s2CenterY = topSafeY + usableH * 0.52;

      const nodeW = isMobile ? Math.min(58, Math.floor(s2W * 0.42)) : isCompact ? 76 : 96;
      const nodeH = isMobile ? 25 : isCompact ? 29 : 34;

      const defs: ReadonlyArray<{ id: NodeId; rx: number; ry: number; meta: string }> = isMobile
        ? [
            { id: 'CLIENT', rx: 0.26, ry: 0.18, meta: 'OBJECT: CLIENT // 4 LIVE RULES' },
            { id: 'RULES', rx: 0.74, ry: 0.18, meta: 'CORE ENGINE // SELF-IMPROVING' },
            { id: 'TEAM', rx: 0.26, ry: 0.5, meta: 'OBJECT: TEAM // 5 LIVE RULES' },
            { id: 'INVOICE', rx: 0.74, ry: 0.5, meta: 'OBJECT: INVOICE // 3 LIVE RULES' },
            { id: 'WORKFLOW', rx: 0.26, ry: 0.82, meta: 'OBJECT: WORKFLOW // 6 LIVE RULES' },
            { id: 'JOB', rx: 0.74, ry: 0.82, meta: 'OBJECT: JOB // 4 LIVE RULES' },
          ]
        : [
            { id: 'CLIENT', rx: 0.14, ry: 0.22, meta: 'OBJECT: CLIENT // 4 LIVE RULES' },
            { id: 'TEAM', rx: 0.14, ry: 0.78, meta: 'OBJECT: TEAM // 5 LIVE RULES' },
            { id: 'RULES', rx: 0.5, ry: 0.18, meta: 'CORE ENGINE // SELF-IMPROVING' },
            { id: 'WORKFLOW', rx: 0.5, ry: 0.82, meta: 'OBJECT: WORKFLOW // 6 LIVE RULES' },
            { id: 'INVOICE', rx: 0.86, ry: 0.26, meta: 'OBJECT: INVOICE // 3 LIVE RULES' },
            { id: 'JOB', rx: 0.86, ry: 0.74, meta: 'OBJECT: JOB // 4 LIVE RULES' },
          ];

      nodes = {};
      nodeList = [];
      for (const d of defs) {
        const x = s2Left + d.rx * s2W;
        const y = topSafeY + 12 + d.ry * (usableH - 24);
        const n: OntologyNode = {
          id: d.id,
          x,
          y,
          w: d.id === 'RULES' ? (isMobile ? Math.min(68, Math.floor(s2W * 0.48)) : isCompact ? 94 : 118) : nodeW,
          h: nodeH,
          meta: d.meta,
          glow: 0,
        };
        nodes[d.id] = n;
        nodeList.push(n);
      }

      edges = [];
      for (const e of EDGE_DEFS) {
        const a = nodes[e.from];
        const b = nodes[e.to];
        if (a && b) {
          edges.push({ ...e, a, b, glow: 0 });
        }
      }

      const s3Left = stage2End + (isMobile ? 10 : isCompact ? 14 : 24);
      const s3Right = width - padX;
      const cardW = Math.max(72, s3Right - s3Left);
      const cardH = isMobile ? 28 : isCompact ? 30 : 34;
      const cardGap = isMobile ? 8 : isCompact ? 10 : 12;
      const totalStackH = outcomes.length * cardH + (outcomes.length - 1) * cardGap;
      const stackStartY = s2CenterY - totalStackH * 0.5;

      const outcomeCards: OutcomeCard[] = outcomes.map((o, idx) => ({
        ...o,
        idx,
        x: s3Left,
        y: stackStartY + idx * (cardH + cardGap),
        w: cardW,
        h: cardH,
      }));

      layout = {
        isCompact,
        padX,
        headerBottomY,
        topSafeY,
        usableH,
        stage1End,
        stage2End,
        s2Left,
        s2Right,
        s2CenterY,
        outcomeCards,
      };
    }

    function spawnInputEvent(immediate: boolean) {
      const scenario = SCENARIOS[scenarioCursor % SCENARIOS.length]!;
      scenarioCursor++;

      const laneNorm = 0.18 + ((scenarioCursor * 0.23) % 0.68);
      const startY = layout.topSafeY + 14 + laneNorm * (layout.usableH - 28);
      const targetNode = nodes[scenario.path[0]];
      const endY = targetNode ? targetNode.y : layout.s2CenterY;

      inputPills.push({
        scenario,
        t: immediate ? 0.52 : 0,
        speed: immediate ? 0.011 : 0.0042 + Math.random() * 0.0012,
        x0: -20,
        y0: startY,
        cp1x: layout.stage1End * 0.35,
        cp1y: startY + (Math.random() - 0.5) * 34,
        cp2x: layout.stage1End * 0.72,
        cp2y: endY + (Math.random() - 0.5) * 18,
        x3: layout.stage1End,
        y3: endY,
      });
    }

    triggerCompilerWaveRef.current = () => {
      spawnInputEvent(true);
      if (nodes.RULES) {
        ripples.push({ x: nodes.RULES.x, y: nodes.RULES.y, r: 10, maxR: 220, alpha: 0.9 });
      }
    };

    function cubicBezier(p0: number, p1: number, p2: number, p3: number, t: number) {
      const u = 1 - t;
      return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
    }

    function quadBezier(p0: number, p1: number, p2: number, t: number) {
      const u = 1 - t;
      return u * u * p0 + 2 * u * t * p1 + t * t * p2;
    }

    function drawRoundedRect(x: number, y: number, w: number, h: number, r: number) {
      const rad = Math.min(r, w * 0.5, h * 0.5);
      ctx.beginPath();
      ctx.moveTo(x + rad, y);
      ctx.lineTo(x + w - rad, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
      ctx.lineTo(x + w, y + h - rad);
      ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
      ctx.lineTo(x + rad, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
      ctx.lineTo(x, y + rad);
      ctx.quadraticCurveTo(x, y, x + rad, y);
      ctx.closePath();
    }

    function findEdge(idA: NodeId, idB: NodeId) {
      return edges.find(
        (e) => (e.from === idA && e.to === idB) || (e.from === idB && e.to === idA),
      );
    }

    function spawnBurst(x: number, y: number) {
      for (let i = 0; i < 12; i++) {
        const angle = (Math.random() - 0.5) * Math.PI * 1.1;
        const speed = 1.2 + Math.random() * 2.4;
        burstParticles.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          alpha: 1,
          size: 1.5 + Math.random() * 1.5,
        });
      }
    }

    function triggerTraversal(scenario: Scenario) {
      const startNode = nodes[scenario.path[0]];
      if (!startNode) return;
      startNode.glow = 1;

      activeTraversals.push({
        scenario,
        step: 0,
        t: 0,
        speed: 0.022,
        codeShown: false,
      });
    }

    function resize() {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      computeLayout();
    }

    const onMouseMove = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      mouse.x = e.clientX - rect.left;
      mouse.y = e.clientY - rect.top;
      mouse.active = true;
    };
    const onMouseLeave = () => {
      mouse.active = false;
      mouse.x = -9999;
      mouse.y = -9999;
      hoveredNodeId = null;
    };
    const onClick = () => {
      spawnInputEvent(true);
    };
    const onTouchStart = () => {
      spawnInputEvent(true);
    };

    canvas.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('mouseleave', onMouseLeave);
    canvas.addEventListener('click', onClick);
    canvas.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('resize', resize);

    function render(now: number) {
      time += 0.016;
      ctx.clearRect(0, 0, width, height);

      if (!lastAutoSpawn || now - lastAutoSpawn > 2400) {
        if (inputPills.length < 4) {
          spawnInputEvent(false);
        }
        lastAutoSpawn = now;
      }

      hoveredNodeId = null;
      if (mouse.active) {
        for (const n of nodeList) {
          if (
            mouse.x >= n.x - n.w * 0.5 - 6 &&
            mouse.x <= n.x + n.w * 0.5 + 6 &&
            mouse.y >= n.y - n.h * 0.5 - 6 &&
            mouse.y <= n.y + n.h * 0.5 + 6
          ) {
            hoveredNodeId = n.id;
            break;
          }
        }
      }

      /* 0. STAGE DIVIDERS & CLEAN STAGE HEADERS */
      ctx.save();
      ctx.setLineDash([3, 5]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(layout.stage2End, 14);
      ctx.lineTo(layout.stage2End, layout.headerBottomY - 14);
      ctx.stroke();
      ctx.restore();

      if (scannerFlash > 0) scannerFlash = Math.max(0, scannerFlash - 0.04);
      const beamAlpha = 0.24 + scannerFlash * 0.65;
      const beamGrad = ctx.createLinearGradient(0, 12, 0, layout.headerBottomY - 14);
      beamGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      beamGrad.addColorStop(0.2, `rgba(255, 255, 255, ${beamAlpha})`);
      beamGrad.addColorStop(0.8, `rgba(255, 255, 255, ${beamAlpha})`);
      beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');

      ctx.strokeStyle = beamGrad;
      ctx.lineWidth = 1 + scannerFlash * 1.5;
      ctx.beginPath();
      ctx.moveTo(layout.stage1End, 12);
      ctx.lineTo(layout.stage1End, layout.headerBottomY - 14);
      ctx.stroke();

      ctx.font = `600 9px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const compLabel = 'COMPILE →';
      const compW = ctx.measureText(compLabel).width + 12;
      ctx.fillStyle = '#050505';
      drawRoundedRect(layout.stage1End - compW * 0.5, 12, compW, 18, 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.32 + scannerFlash * 0.6})`;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = `rgba(255, 255, 255, ${0.75 + scannerFlash * 0.25})`;
      ctx.fillText(compLabel, layout.stage1End, 21.5);

      ctx.font = `500 9.5px ${FONT_STACK}`;
      ctx.fillStyle = 'rgba(163, 163, 163, 0.72)';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(
        layout.isCompact ? '01 / OPS' : '01 / MESSY OPERATIONS',
        layout.padX,
        layout.headerBottomY,
      );
      ctx.textAlign = 'center';
      ctx.fillText(
        layout.isCompact ? '02 / ONTOLOGY (CODE)' : '02 / BUSINESS ONTOLOGY (CODE)',
        (layout.stage1End + layout.stage2End) * 0.5,
        layout.headerBottomY,
      );
      ctx.textAlign = 'right';
      ctx.fillText(
        layout.isCompact ? '03 / OUTCOMES' : '03 / AUTONOMOUS OUTCOMES',
        width - layout.padX,
        layout.headerBottomY,
      );

      /* 1. STAGE 1: MESSY OPERATIONS */
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
      ctx.lineWidth = 1;
      for (let i = 0; i < 5; i++) {
        const yA = layout.topSafeY + 14 + (i / 4) * (layout.usableH - 28);
        const yB = layout.topSafeY + 26 + ((4 - i) / 4) * (layout.usableH - 52);
        ctx.beginPath();
        ctx.moveTo(0, yA);
        ctx.bezierCurveTo(
          layout.stage1End * 0.4,
          yA + Math.sin(time + i) * 10,
          layout.stage1End * 0.7,
          yB,
          layout.stage1End,
          yB,
        );
        ctx.stroke();
      }

      for (let i = inputPills.length - 1; i >= 0; i--) {
        const p = inputPills[i]!;
        p.t += p.speed;

        if (p.t >= 1) {
          scannerFlash = 1.0;
          spawnBurst(p.x3, p.y3);
          triggerTraversal(p.scenario);
          inputPills.splice(i, 1);
          continue;
        }

        const px = cubicBezier(p.x0, p.cp1x, p.cp2x, p.x3, p.t);
        const py = cubicBezier(p.y0, p.cp1y, p.cp2y, p.y3, p.t);

        const alpha = Math.min(1, p.t * 4) * (p.t > 0.9 ? (1 - p.t) * 10 : 1);

        ctx.font = layout.isCompact ? `400 9.5px ${FONT_STACK}` : `400 11px ${FONT_STACK}`;
        const label = layout.isCompact
          ? (p.scenario.inputLabel.split(' · ')[1] ?? p.scenario.inputLabel)
          : p.scenario.inputLabel;
        const tw = ctx.measureText(label).width;
        const pillW = tw + 18;
        const pillH = layout.isCompact ? 22 : 25;

        ctx.fillStyle = `rgba(14, 14, 14, ${0.94 * alpha})`;
        drawRoundedRect(px - pillW * 0.5, py - pillH * 0.5, pillW, pillH, 12);
        ctx.fill();

        ctx.strokeStyle = `rgba(255, 255, 255, ${0.28 * alpha})`;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = `rgba(235, 235, 235, ${0.92 * alpha})`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, px, py + 0.5);
      }

      for (let i = burstParticles.length - 1; i >= 0; i--) {
        const bp = burstParticles[i]!;
        bp.x += bp.vx;
        bp.y += bp.vy;
        bp.alpha -= 0.035;
        if (bp.alpha <= 0) {
          burstParticles.splice(i, 1);
          continue;
        }
        ctx.fillStyle = `rgba(255, 255, 255, ${bp.alpha})`;
        ctx.beginPath();
        ctx.arc(bp.x, bp.y, bp.size, 0, Math.PI * 2);
        ctx.fill();
      }

      /* 2. STAGE 2: LIVING BUSINESS ONTOLOGY GRAPH */
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i]!;
        rp.r += 3.2;
        rp.alpha *= 0.965;
        if (rp.r >= rp.maxR || rp.alpha < 0.02) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.strokeStyle = `rgba(255, 255, 255, ${rp.alpha * 0.45})`;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.stroke();
      }

      for (const e of edges) {
        if (e.glow > 0) e.glow = Math.max(0, e.glow - 0.022);

        const isConnectedToHover =
          hoveredNodeId !== null && (e.from === hoveredNodeId || e.to === hoveredNodeId);
        const dimFactor = hoveredNodeId !== null && !isConnectedToHover ? 0.25 : 1;

        const baseAlpha = isConnectedToHover ? 0.78 : (0.14 + e.glow * 0.75) * dimFactor;
        ctx.strokeStyle = `rgba(255, 255, 255, ${baseAlpha})`;
        ctx.lineWidth = isConnectedToHover || e.glow > 0.2 ? 1.5 : 1;

        ctx.beginPath();
        ctx.moveTo(e.a.x, e.a.y);
        ctx.lineTo(e.b.x, e.b.y);
        ctx.stroke();

        if (!layout.isCompact && (e.glow > 0.25 || isConnectedToHover)) {
          const mx = (e.a.x + e.b.x) * 0.5;
          const my = (e.a.y + e.b.y) * 0.5;
          ctx.font = `500 8px ${FONT_STACK}`;
          const lw = ctx.measureText(e.label).width + 8;
          ctx.fillStyle = '#050505';
          ctx.fillRect(mx - lw * 0.5, my - 6, lw, 12);
          ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, Math.max(e.glow, isConnectedToHover ? 0.9 : 0))})`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(e.label, mx, my + 0.5);
        }
      }

      for (let i = activeTraversals.length - 1; i >= 0; i--) {
        const tr = activeTraversals[i]!;
        tr.t += tr.speed;

        let fromPt: { x: number; y: number } | undefined;
        let toPt: { x: number; y: number } | undefined;

        if (tr.step < 2) {
          const idA = tr.scenario.path[tr.step];
          const idB = tr.scenario.path[tr.step + 1];
          if (idA && idB) {
            fromPt = nodes[idA];
            toPt = nodes[idB];
            const edge = findEdge(idA, idB);
            if (edge) edge.glow = Math.max(edge.glow, 0.9);
          }
        } else {
          const lastNode = nodes[tr.scenario.path[2]];
          const card = layout.outcomeCards[tr.scenario.outcomeIdx];
          if (lastNode && card) {
            fromPt = lastNode;
            toPt = { x: card.x, y: card.y + card.h * 0.5 };

            ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(fromPt.x, fromPt.y);
            ctx.lineTo(toPt.x, toPt.y);
            ctx.stroke();
          }
        }

        if (tr.t >= 1) {
          if (tr.step < 2) {
            const nextId = tr.scenario.path[tr.step + 1];
            const arrived = nextId ? nodes[nextId] : undefined;
            if (arrived) {
              arrived.glow = 1.0;
              if (tr.step === 0 && !tr.codeShown) {
                tr.codeShown = true;
                floatingCodes.push({
                  text: tr.scenario.codeCall,
                  x: arrived.x,
                  y: arrived.y - arrived.h * 0.5 - 12,
                  alpha: 1,
                  vy: -0.18,
                });
              }
            }
            tr.step++;
            tr.t = 0;
          } else {
            const oc = outcomes[tr.scenario.outcomeIdx];
            if (oc) {
              oc.glow = 1.0;
              oc.checkProgress = 1.0;
            }
            if (feedbackArcs.length < 2) {
              feedbackArcs.push({
                t: 0,
                speed: 0.0052,
                label: LEARNINGS[learningCursor % LEARNINGS.length]!,
              });
              learningCursor++;
            }
            activeTraversals.splice(i, 1);
          }
          continue;
        }

        if (fromPt && toPt) {
          const px = fromPt.x + (toPt.x - fromPt.x) * tr.t;
          const py = fromPt.y + (toPt.y - fromPt.y) * tr.t;

          ctx.save();
          ctx.shadowColor = '#FFFFFF';
          ctx.shadowBlur = 10;
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(px, py, 3.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      for (const n of nodeList) {
        if (n.glow > 0) n.glow = Math.max(0, n.glow - 0.018);

        const isHovered = hoveredNodeId === n.id;
        const isRules = n.id === 'RULES';
        const highlight = Math.max(n.glow, isHovered ? 1 : 0);

        const x = n.x - n.w * 0.5;
        const y = n.y - n.h * 0.5;

        ctx.save();
        if (highlight > 0.15) {
          ctx.shadowColor = 'rgba(255, 255, 255, 0.5)';
          ctx.shadowBlur = 14 * highlight;
        }

        ctx.fillStyle = highlight > 0.5 ? '#181818' : '#0A0A0A';
        drawRoundedRect(x, y, n.w, n.h, 4);
        ctx.fill();

        ctx.strokeStyle = `rgba(255, 255, 255, ${0.28 + highlight * 0.72})`;
        ctx.lineWidth = isRules || highlight > 0.3 ? 1.4 : 1;
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = `rgba(255, 255, 255, ${0.12 + highlight * 0.35})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 4, y + 1);
        ctx.lineTo(x + n.w - 4, y + 1);
        ctx.stroke();

        const displayLabel = isRules ? `RULES v1.${rulesMinorVersion}` : n.id;
        ctx.font = layout.isCompact ? `600 9px ${FONT_STACK}` : `600 10.5px ${FONT_STACK}`;
        ctx.fillStyle = `rgba(255, 255, 255, ${0.78 + highlight * 0.22})`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(displayLabel, n.x, n.y + 0.5);
      }

      for (let i = floatingCodes.length - 1; i >= 0; i--) {
        const fc = floatingCodes[i]!;
        fc.y += fc.vy;
        fc.alpha -= 0.011;
        if (fc.alpha <= 0) {
          floatingCodes.splice(i, 1);
          continue;
        }
        ctx.font = `500 9.5px ${FONT_STACK}`;
        const tw = ctx.measureText(fc.text).width + 12;
        ctx.fillStyle = `rgba(255, 255, 255, ${0.95 * fc.alpha})`;
        drawRoundedRect(fc.x - tw * 0.5, fc.y - 9, tw, 18, 3);
        ctx.fill();

        ctx.fillStyle = `rgba(5, 5, 5, ${fc.alpha})`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(fc.text, fc.x, fc.y + 0.5);
      }

      if (hoveredNodeId) {
        const hoveredNode = nodes[hoveredNodeId];
        if (hoveredNode) {
          ctx.font = `500 9.5px ${FONT_STACK}`;
          ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(hoveredNode.meta, layout.s2Left, 21.5);
        }
      }

      /* 3. STAGE 3: TANGIBLE AUTONOMOUS OUTCOMES */
      for (let i = 0; i < layout.outcomeCards.length; i++) {
        const card = layout.outcomeCards[i]!;
        const state = outcomes[i]!;
        if (state.glow > 0) state.glow = Math.max(0, state.glow - 0.014);
        if (state.checkProgress > 0) state.checkProgress = Math.max(0, state.checkProgress - 0.004);

        const g = state.glow;

        ctx.save();
        if (g > 0.1) {
          ctx.shadowColor = 'rgba(255, 255, 255, 0.35)';
          ctx.shadowBlur = 12 * g;
        }
        ctx.fillStyle = g > 0.2 ? '#141414' : '#0A0A0A';
        drawRoundedRect(card.x, card.y, card.w, card.h, 4);
        ctx.fill();

        ctx.strokeStyle = `rgba(255, 255, 255, ${0.18 + g * 0.72})`;
        ctx.lineWidth = g > 0.2 ? 1.25 : 1;
        ctx.stroke();
        ctx.restore();

        const cx = card.x + (layout.isCompact ? 12 : 15);
        const cy = card.y + card.h * 0.5;
        const checked = state.checkProgress > 0.1;

        ctx.beginPath();
        ctx.arc(cx, cy, layout.isCompact ? 5.5 : 6.5, 0, Math.PI * 2);
        ctx.fillStyle = checked ? `rgba(255, 255, 255, ${0.25 + g * 0.75})` : 'transparent';
        ctx.fill();
        ctx.strokeStyle = `rgba(255, 255, 255, ${0.35 + g * 0.65})`;
        ctx.lineWidth = 1;
        ctx.stroke();

        if (checked) {
          ctx.font = `700 8px ${FONT_STACK}`;
          ctx.fillStyle = g > 0.3 ? '#050505' : '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('✓', cx, cy + 0.5);
        }

        const textStartX = card.x + (layout.isCompact ? 22 : 28);
        ctx.font = layout.isCompact ? `400 9px ${FONT_STACK}` : `400 11px ${FONT_STACK}`;
        ctx.fillStyle = `rgba(255, 255, 255, ${0.62 + g * 0.38})`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const maxTextW = Math.max(24, card.w - (layout.isCompact ? 27 : 34));
        const outcomeText = width < 640 ? state.shortLabel : state.label;
        ctx.fillText(outcomeText, textStartX, cy + 0.5, maxTextW);
      }

      /* 4. STAGE 4: OVERHEAD SELF-IMPROVING FEEDBACK ARC -> RULES NODE */
      const rulesNode = nodes.RULES;
      const topOutcome = layout.outcomeCards[0];
      if (rulesNode && topOutcome) {
        const arcStartX = topOutcome.x + topOutcome.w * 0.45;
        const arcStartY = topOutcome.y - 6;
        const arcEndX = rulesNode.x;
        const arcEndY = rulesNode.y - rulesNode.h * 0.5 - 4;
        const arcCtrlX = (arcStartX + arcEndX) * 0.5;
        const arcCtrlY = 10;

        ctx.save();
        ctx.setLineDash([4, 5]);
        ctx.lineDashOffset = time * 18;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(arcStartX, arcStartY);
        ctx.quadraticCurveTo(arcCtrlX, arcCtrlY, arcEndX, arcEndY);
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
        ctx.beginPath();
        ctx.moveTo(arcEndX, arcEndY + 2);
        ctx.lineTo(arcEndX - 3.5, arcEndY - 4);
        ctx.lineTo(arcEndX + 3.5, arcEndY - 4);
        ctx.closePath();
        ctx.fill();

        let activeLearningLabel: string | null = null;
        for (let i = feedbackArcs.length - 1; i >= 0; i--) {
          const fb = feedbackArcs[i]!;
          fb.t += fb.speed;
          activeLearningLabel = fb.label;

          if (fb.t >= 1) {
            rulesMinorVersion++;
            rulesNode.glow = 1.0;
            ripples.push({
              x: rulesNode.x,
              y: rulesNode.y,
              r: 10,
              maxR: layout.isCompact ? 140 : 210,
              alpha: 0.85,
            });
            feedbackArcs.splice(i, 1);
            continue;
          }

          const fx = quadBezier(arcStartX, arcCtrlX, arcEndX, fb.t);
          const fy = quadBezier(arcStartY, arcCtrlY, arcEndY, fb.t);

          ctx.save();
          ctx.shadowColor = '#FFFFFF';
          ctx.shadowBlur = 10;
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(fx, fy, 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        const apexX = quadBezier(arcStartX, arcCtrlX, arcEndX, 0.5);
        const apexY = quadBezier(arcStartY, arcCtrlY, arcEndY, 0.5);
        const badgeText = activeLearningLabel
          ? `↻ ${activeLearningLabel}`
          : '↻ SELF-IMPROVING LOOP';

        ctx.font = layout.isCompact ? `500 8px ${FONT_STACK}` : `500 9px ${FONT_STACK}`;
        const badgeW = ctx.measureText(badgeText).width + 14;
        const badgeH = 18;

        ctx.fillStyle = '#050505';
        drawRoundedRect(apexX - badgeW * 0.5, apexY - badgeH * 0.5, badgeW, badgeH, 9);
        ctx.fill();
        ctx.strokeStyle = activeLearningLabel
          ? 'rgba(255, 255, 255, 0.55)'
          : 'rgba(255, 255, 255, 0.24)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = activeLearningLabel
          ? 'rgba(255, 255, 255, 0.95)'
          : 'rgba(180, 180, 180, 0.85)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, apexX, apexY + 0.5);
      }

      /* 5. SUBTLE MONOCHROME CURSOR CROSSHAIR RETICLE */
      if (mouse.active) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.lineWidth = 1;
        const arm = 7;
        const gap = 3;

        ctx.beginPath();
        ctx.moveTo(mouse.x - arm, mouse.y);
        ctx.lineTo(mouse.x - gap, mouse.y);
        ctx.moveTo(mouse.x + gap, mouse.y);
        ctx.lineTo(mouse.x + arm, mouse.y);
        ctx.moveTo(mouse.x, mouse.y - arm);
        ctx.lineTo(mouse.x, mouse.y - gap);
        ctx.moveTo(mouse.x, mouse.y + gap);
        ctx.lineTo(mouse.x, mouse.y + arm);
        ctx.stroke();
        ctx.restore();
      }

      rafId = requestAnimationFrame(render);
    }

    resize();
    spawnInputEvent(true);
    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      canvas.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('mouseleave', onMouseLeave);
      canvas.removeEventListener('click', onClick);
      canvas.removeEventListener('touchstart', onTouchStart);
      triggerCompilerWaveRef.current = null;
    };
  }, []);

  async function handleWaitlistSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = email.trim();

    if (!EMAIL_REGEX.test(trimmed)) {
      setFormError('PLEASE ENTER A VALID WORK EMAIL ADDRESS');
      emailInputRef.current?.focus();
      return;
    }

    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setFormError('PLEASE COMPLETE THE HUMAN VERIFICATION CHECK');
      return;
    }

    setFormError(null);
    setSubmitting(true);
    triggerCompilerWaveRef.current?.();

    const startedAt = Date.now();
    try {
      await api.joinWaitlist(trimmed, 'landing', turnstileToken);
      // Keep the brief compiling animation feel (min 450ms)
      const elapsed = Date.now() - startedAt;
      if (elapsed < 450) {
        await new Promise((r) => setTimeout(r, 450 - elapsed));
      }
      setConfirmed(true);
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message.toUpperCase()
          : 'UNABLE TO REGISTER RIGHT NOW — PLEASE TRY AGAIN';
      setFormError(msg);
      if (TURNSTILE_SITE_KEY && window.turnstile && turnstileWidgetIdRef.current !== null) {
        window.turnstile.reset(turnstileWidgetIdRef.current);
        setTurnstileToken(undefined);
      }
      emailInputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  }

  function handleResetWaitlist() {
    setConfirmed(false);
    setEmail('');
    setFormError(null);
    setTimeout(() => emailInputRef.current?.focus(), 0);
  }

  function handleModalCta() {
    setModalSection(null);
    if (!confirmed) {
      emailInputRef.current?.focus();
    }
  }

  return (
    <div className="yastr-landing mono-grid-bg min-h-[100dvh] xl:h-[100dvh] xl:overflow-hidden flex flex-col justify-between text-white selection:bg-white selection:text-black">
      {/* ==================== TOP NAVIGATION BAR ==================== */}
      <header className="w-full max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 pt-4 sm:pt-7 pb-2 flex items-center justify-between gap-2 z-20 shrink-0">
        {/* Left: Monochrome Swiss Wordmark + Nav Links */}
        <div className="flex items-center gap-4 sm:gap-10 min-w-0">
          <a href="/" className="flex items-center focus:outline-none shrink-0" aria-label="yastr home">
            <span className="font-sans font-medium text-[20px] sm:text-[21px] tracking-[-0.045em] text-white lowercase leading-none hover:opacity-80 transition-opacity">
              yastr
            </span>
          </a>

          <nav className="flex items-center gap-3.5 sm:gap-7" aria-label="Primary">
            <button
              type="button"
              onClick={() => setModalSection('Research')}
              className="text-xs sm:text-sm font-normal tracking-[-0.015em] text-subtext hover:text-white transition-colors py-1.5 px-1 cursor-pointer"
            >
              Research
            </button>
            <button
              type="button"
              onClick={() => setModalSection('Blog')}
              className="text-xs sm:text-sm font-normal tracking-[-0.015em] text-subtext hover:text-white transition-colors py-1.5 px-1 cursor-pointer"
            >
              Blog
            </button>
          </nav>
        </div>

        {/* Right: Minimalist Monochrome Status Badge with 1px Corner Brackets */}
        <div className="corner-brackets border border-hairline bg-surface/90 shrink-0">
          <div className="corner-brackets-inner px-2.5 sm:px-3.5 py-1.5 sm:py-2 flex items-center gap-2 sm:gap-2.5">
            <span className="status-dot-pulse shrink-0" aria-hidden="true" />
            <span className="font-mono text-[9.5px] sm:text-[11px] font-medium tracking-[0.14em] text-white uppercase whitespace-nowrap">
              COMING SOON
            </span>
          </div>
        </div>
      </header>

      {/* ==================== CENTERED HERO SECTION ==================== */}
      <main className="w-full max-w-6xl mx-auto px-4 sm:px-8 flex flex-col items-center justify-center text-center z-20 py-6 sm:py-10 lg:py-6 flex-1">
        {/* Swiss Neo-Grotesque Headline — strictly 2 balanced lines on Tablet & PC, clean on Mobile */}
        <h1 className="swiss-headline text-[clamp(1.95rem,7.8vw,2.5rem)] sm:text-[clamp(2.25rem,5.7vw,4.6rem)] text-white max-w-full">
          <span className="sm:whitespace-nowrap">Turning Businesses into code</span>
          <br />
          <span className="sm:whitespace-nowrap">&amp; Making it self-improving.</span>
        </h1>

        {/* Concise Muted Gray Sub-Headline */}
        <p className="mt-4 sm:mt-5 text-[13.5px] sm:text-base lg:text-[1.05rem] text-subtext max-w-xl leading-relaxed font-normal tracking-[-0.01em] px-1 sm:px-0">
          The operating layer that compiles company operations into deterministic code and autonomous feedback loops.
        </p>

        {/* Clean Monochrome Waitlist Sign-Up Box */}
        <div className="mt-6 sm:mt-8 w-full max-w-[520px]">
          <div className="corner-brackets p-[4px] border border-hairline bg-surface/85">
            <div className="corner-brackets-inner">
              {!confirmed ? (
                <form
                  id="waitlist-form"
                  onSubmit={(e) => void handleWaitlistSubmit(e)}
                  noValidate
                  className="flex flex-col sm:flex-row items-stretch gap-2"
                >
                  <label htmlFor="email-input" className="sr-only">
                    Work Email
                  </label>
                  <input
                    ref={emailInputRef}
                    id="email-input"
                    type="email"
                    autoComplete="email"
                    value={email}
                    disabled={submitting}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (formError) setFormError(null);
                    }}
                    placeholder="ENTER YOUR WORK EMAIL"
                    className="yastr-input flex-1 min-h-[44px] bg-obsidian border border-white/25 px-4 py-3 sm:py-3.5 font-mono text-base sm:text-[13px] tracking-wider text-white placeholder:text-xs sm:placeholder:text-[13px] placeholder:text-muted transition-colors rounded-none"
                    required
                  />
                  <button
                    id="submit-btn"
                    type="submit"
                    disabled={submitting}
                    className="min-h-[44px] bg-white hover:bg-silver active:scale-[0.99] text-black font-mono font-semibold text-xs sm:text-[13px] tracking-[0.1em] px-5 py-3 sm:py-3.5 uppercase transition-all flex items-center justify-center gap-2 shrink-0 cursor-pointer rounded-none disabled:opacity-80"
                  >
                    <span id="submit-btn-label">
                      {submitting ? 'COMPILING...' : 'REQUEST ACCESS'}
                    </span>
                    <span id="submit-btn-arrow" aria-hidden="true">
                      {submitting ? '◌' : '↗'}
                    </span>
                  </button>
                </form>
              ) : (
                <div
                  id="waitlist-confirmed"
                  className="bg-obsidian border border-white/40 px-4 py-3.5 flex flex-col sm:flex-row items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2.5 font-mono text-xs sm:text-[13px] tracking-wider text-white">
                    <span className="font-bold">✓</span>
                    <span>REGISTERED — YOU&apos;RE IN THE QUEUE</span>
                  </div>
                  <button
                    id="reset-waitlist-btn"
                    type="button"
                    onClick={handleResetWaitlist}
                    className="font-mono text-[10px] tracking-[0.12em] uppercase text-subtext hover:text-white underline underline-offset-4 transition-colors cursor-pointer"
                  >
                    USE ANOTHER EMAIL
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Inline Validation Error Message */}
          {formError && (
            <p
              id="form-error"
              role="alert"
              className="mt-2 font-mono text-[11px] tracking-wider text-silver text-left pl-1"
            >
              ! {formError}
            </p>
          )}

          {TURNSTILE_SITE_KEY && !confirmed && (
            <div ref={turnstileContainerRef} className="mt-2 flex justify-center" />
          )}

          {/* Minimal Monochrome Status Bar */}
          <div className="mt-3.5 border border-dashed border-hairline bg-surface/70 px-4 py-2 flex items-center justify-between gap-3">
            <div className="font-mono text-[10px] sm:text-[11px] tracking-[0.12em] text-subtext uppercase truncate">
              STATUS: PRIVATE BETA <span className="text-white mx-1">/</span> ONBOARDING SELECT TEAMS
              <span className="cursor-blink" aria-hidden="true" />
            </div>
            <span className="hidden sm:inline-block font-mono text-[10px] tracking-[0.14em] text-muted uppercase shrink-0">
              SCHEMA v2.4
            </span>
          </div>
        </div>
      </main>

      {/* ==================== BOTTOM FULL-WIDTH MONOCHROME ANIMATION ==================== */}
      <section
        aria-label="Live monochrome architectural visualization of Yastr compiling business operations into self-improving code"
        className="relative w-full h-[290px] sm:h-[340px] lg:h-[40vh] min-h-[260px] max-h-[430px] shrink-0 overflow-hidden z-10 border-t border-hairline/70 cursor-pointer"
      >
        <canvas ref={canvasRef} id="architecture-canvas" className="block w-full h-full" />
      </section>

      {/* ==================== MONOCHROME MODAL (RESEARCH / BLOG) ==================== */}
      <div
        id="dispatch-modal"
        className={`modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm ${
          modalSection ? 'open' : ''
        }`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) setModalSection(null);
        }}
      >
        <div className="modal-panel w-full max-w-md bg-obsidian border border-white/30 shadow-2xl corner-brackets">
          <div className="corner-brackets-inner p-6 sm:p-7">
            <div className="flex items-center justify-between border-b border-hairline pb-3.5">
              <div className="flex items-center gap-2.5">
                <span className="status-dot-pulse" aria-hidden="true" />
                <h2
                  id="modal-title"
                  className="font-mono text-xs font-semibold tracking-[0.15em] uppercase text-white"
                >
                  YASTR // {(modalSection ?? 'DISPATCHES').toUpperCase()}
                </h2>
              </div>
              <button
                id="close-modal-btn"
                type="button"
                aria-label="Close modal"
                onClick={() => setModalSection(null)}
                className="font-mono text-xs text-subtext hover:text-white border border-hairline hover:border-white/60 px-2 py-0.5 transition-colors cursor-pointer"
              >
                ESC
              </button>
            </div>

            <div id="modal-body" className="mt-5 space-y-3">
              <p className="font-sans text-sm sm:text-[15px] text-silver leading-relaxed">
                Technical papers and engineering dispatches on deterministic business compilation and autonomous ontology loops are publishing soon.
              </p>
              <div className="border border-hairline bg-surface p-3 font-mono text-[11px] text-muted space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-white/80">01 // BUSINESS-AS-CODE COMPILERS</span>
                  <span>UPCOMING</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-white/80">02 // SELF-IMPROVING OPS GRAPHS</span>
                  <span>UPCOMING</span>
                </div>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                id="modal-cta-btn"
                type="button"
                onClick={handleModalCta}
                className="bg-white hover:bg-silver text-black font-mono font-semibold text-xs tracking-[0.1em] uppercase px-4 py-2.5 transition-colors cursor-pointer"
              >
                REQUEST ACCESS ↗
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
