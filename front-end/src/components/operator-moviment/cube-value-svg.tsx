import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';

/**
 * QR ilustrativo (não é um código real): grade 13x13 com os três marcadores
 * de canto (anel + miolo) e módulos pseudoaleatórios fixos (semente constante).
 */
const QR_SIZE = 13;
const FINDER = 5;

function finderModule(r: number, c: number): boolean | null {
  const corners: [number, number][] = [
    [0, 0],
    [0, QR_SIZE - FINDER],
    [QR_SIZE - FINDER, 0],
  ];
  for (const [r0, c0] of corners) {
    const dr = r - r0;
    const dc = c - c0;
    // Área do marcador + 1 módulo de respiro em volta.
    if (dr >= -1 && dr <= FINDER && dc >= -1 && dc <= FINDER) {
      if (dr < 0 || dc < 0 || dr >= FINDER || dc >= FINDER) return false;
      const ring = dr === 0 || dc === 0 || dr === FINDER - 1 || dc === FINDER - 1;
      const center = dr >= 2 && dr <= 2 && dc >= 2 && dc <= 2;
      return ring || center;
    }
  }
  return null;
}

function qrCells(): { x: number; y: number; w: number }[] {
  const cell = 40 / QR_SIZE;
  const out: { x: number; y: number; w: number }[] = [];
  let seed = 20260611;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let r = 0; r < QR_SIZE; r += 1) {
    for (let c = 0; c < QR_SIZE; c += 1) {
      const finder = finderModule(r, c);
      const on = finder ?? rand() > 0.5;
      if (on) out.push({ x: 5 + c * cell, y: 5 + r * cell, w: cell + 0.1 });
    }
  }
  return out;
}

const QR = qrCells();

/** Placa branca arredondada com o QR em preto (como nas faces do cubo físico). */
function QrPanel() {
  return (
    <>
      <rect x="3" y="3" width="44" height="44" rx="6" className="fill-white" />
      <g className="fill-zinc-900">
        {QR.map((q) => (
          <rect key={`${q.x}-${q.y}`} x={q.x} y={q.y} width={q.w} height={q.w} />
        ))}
      </g>
    </>
  );
}

/** Largura aproximada (em em) do texto em Arial Bold, para caber com respiro na face. */
function estimateTextEm(value: string): number {
  let em = 0;
  for (const ch of value) {
    if (/[MW]/.test(ch)) em += 0.83;
    else if (/[A-Z]/.test(ch)) em += 0.72;
    else if (/[0-9]/.test(ch)) em += 0.556;
    else em += 0.6;
  }
  return Math.max(em, 0.556);
}

/** Face de 50: o número ocupa no máximo 34 de largura (8 de respiro de cada lado). */
function cubeFontSize(value: string): number {
  return Math.min(22, 34 / estimateTextEm(value));
}

/**
 * Ilustração do cubo físico (prisma): frente azul com o número em branco,
 * QR ilustrativo no topo e na lateral direita. Projeção oblíqua: a frente
 * fica de pé, então o número aparece reto e legível.
 */
export function CubeValueSvg({
  value,
  className,
  style,
}: {
  value: string;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      viewBox="-2 -2 118 112"
      role="img"
      aria-label={`Cubo ${value}`}
      className={cn('shrink-0', className)}
      style={style}
    >
      {/* topo */}
      <g transform="matrix(1.4 0 -0.72 0.56 40 6)">
        <rect width="50" height="50" className="fill-blue-600" />
        <QrPanel />
      </g>
      {/* lateral direita */}
      <g transform="matrix(0.72 -0.56 0 1.4 74 34)">
        <rect width="50" height="50" className="fill-blue-800" />
        <QrPanel />
      </g>
      {/* frente com o número */}
      <g transform="matrix(1.4 0 0 1.4 4 34)">
        <rect width="50" height="50" className="fill-blue-700" />
        <text
          x="25"
          y="26"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={cubeFontSize(value)}
          fontWeight="800"
          fontFamily="Arial, Helvetica, sans-serif"
          className="fill-white"
        >
          {value}
        </text>
      </g>
      {/* contorno com as pontas levemente arredondadas */}
      <g
        fill="none"
        strokeLinejoin="round"
        strokeLinecap="round"
        className="stroke-blue-900"
      >
        <path d="M4 34 L40 6 L110 6 L110 76 L74 104 L4 104 Z" strokeWidth="2.5" />
        <path d="M4 34 L74 34 L110 6 M74 34 L74 104" strokeWidth="1" />
      </g>
    </svg>
  );
}
