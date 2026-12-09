import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/cn';
import type { TyrePosition, TyreReading } from '@/lib/domain/fleet/mechanical';

/**
 * A top-down plan of a car, front at the top, driver's side on the left.
 *
 * Its coordinates are the damage register's: x across the width from -1
 * (driver) to 1 (passenger), z along the length from -1 (rear) to 1 (front).
 * That is the same frame the 3D inspection model projects into, so a dent the
 * renter tapped on the model sits in the same place here.
 *
 * No hooks and no handlers of its own, so server pages render it directly and
 * the interactive "log damage" form wraps it on the client.
 */

export const PLAN_WIDTH = 200;
export const PLAN_HEIGHT = 420;
const CENTRE_X = 100;
const CENTRE_Y = 210;
const HALF_WIDTH = 64;
const HALF_LENGTH = 186;

export function planToSvg(x: number, z: number): { cx: number; cy: number } {
  return { cx: CENTRE_X + x * HALF_WIDTH, cy: CENTRE_Y - z * HALF_LENGTH };
}

export function svgToPlan(cx: number, cy: number): { x: number; z: number } {
  const clamp = (value: number) => Math.max(-1, Math.min(1, value));
  return { x: clamp((cx - CENTRE_X) / HALF_WIDTH), z: clamp((CENTRE_Y - cy) / HALF_LENGTH) };
}

const WHEELS: Record<TyrePosition, { x: number; y: number; labelX: number; anchor: 'end' | 'start' }> = {
  FL: { x: 25, y: 78, labelX: 19, anchor: 'end' },
  FR: { x: 165, y: 78, labelX: 181, anchor: 'start' },
  RL: { x: 25, y: 306, labelX: 19, anchor: 'end' },
  RR: { x: 165, y: 306, labelX: 181, anchor: 'start' },
};

const TYRE_FILL: Record<TyreReading['level'], string> = {
  OK: 'var(--color-ink-700)',
  ADVISORY: 'var(--color-ink-700)',
  ATTENTION: 'var(--color-warn)',
  UNSAFE: 'var(--color-danger)',
};

export function CarPlan({
  tyres,
  children,
  className,
  title,
  ...svgProps
}: {
  tyres?: readonly TyreReading[];
  children?: ReactNode;
  title: string;
} & Omit<ComponentProps<'svg'>, 'children'>) {
  const byPosition = new Map(tyres?.map((tyre) => [tyre.position, tyre]));
  const labelled = Boolean(tyres);

  return (
    <svg
      viewBox={labelled ? `-62 0 ${PLAN_WIDTH + 124} ${PLAN_HEIGHT}` : `0 0 ${PLAN_WIDTH} ${PLAN_HEIGHT}`}
      className={cn('h-auto w-full', className)}
      role="img"
      aria-label={title}
      {...svgProps}
    >
      <title>{title}</title>

      {/* Wheels sit under the body so the arches read correctly. */}
      {(Object.keys(WHEELS) as TyrePosition[]).map((position) => {
        const wheel = WHEELS[position];
        const reading = byPosition.get(position);
        return (
          <g key={position}>
            <rect
              x={wheel.x}
              y={wheel.y}
              width={10}
              height={36}
              rx={3}
              fill={reading ? TYRE_FILL[reading.level] : 'var(--color-ink-750)'}
            />
            {labelled && reading ? (
              <>
                <text
                  x={wheel.labelX}
                  y={wheel.y + 16}
                  textAnchor={wheel.anchor}
                  className="numeric"
                  fontSize={21}
                  fontWeight={600}
                  fill={reading.level === 'UNSAFE' ? 'var(--color-danger)' : reading.level === 'ATTENTION' ? 'var(--color-warn)' : 'var(--color-chalk)'}
                >
                  {reading.mm === null ? '—' : `${reading.mm.toFixed(1)}`}
                </text>
                <text x={wheel.labelX} y={wheel.y + 36} textAnchor={wheel.anchor} fontSize={15} fill="var(--color-slate-dim)">
                  {position} mm
                </text>
              </>
            ) : null}
          </g>
        );
      })}

      {/* Body */}
      <rect x={36} y={22} width={128} height={376} rx={46} fill="var(--color-ink-850)" stroke="var(--hairline-strong)" strokeWidth={1.5} />
      {/* Bonnet crease lines, windscreen, roof, rear window */}
      <path d="M70 40 L64 112 M130 40 L136 112" stroke="var(--hairline)" strokeWidth={1} fill="none" />
      <path d="M56 118 L144 118 L136 160 L64 160 Z" fill="var(--color-ink-800)" stroke="var(--hairline-strong)" strokeWidth={1} />
      <rect x={64} y={160} width={72} height={150} rx={10} fill="var(--color-ink-880)" stroke="var(--hairline)" strokeWidth={1} />
      <path d="M64 310 L136 310 L142 340 L58 340 Z" fill="var(--color-ink-800)" stroke="var(--hairline-strong)" strokeWidth={1} />
      {/* Mirrors */}
      <rect x={24} y={150} width={14} height={8} rx={3} fill="var(--color-ink-800)" stroke="var(--hairline-strong)" strokeWidth={1} />
      <rect x={162} y={150} width={14} height={8} rx={3} fill="var(--color-ink-800)" stroke="var(--hairline-strong)" strokeWidth={1} />
      {/* Light clusters */}
      <path d="M48 36 Q60 28 74 27 M152 36 Q140 28 126 27" stroke="var(--color-mist)" strokeOpacity={0.5} strokeWidth={2.5} fill="none" strokeLinecap="round" />
      <path d="M50 386 Q62 393 76 394 M150 386 Q138 393 124 394" stroke="var(--color-danger)" strokeOpacity={0.55} strokeWidth={2.5} fill="none" strokeLinecap="round" />

      <text x={100} y={14} textAnchor="middle" fontSize={labelled ? 15 : 12.5} fill="var(--color-slate-dim)">
        Front
      </text>
      {!labelled ? (
        <>
          <text x={11} y={215} textAnchor="middle" fontSize={12.5} fill="var(--color-slate-dim)" transform="rotate(-90 11 215)">
            Driver side
          </text>
          <text x={189} y={215} textAnchor="middle" fontSize={12.5} fill="var(--color-slate-dim)" transform="rotate(90 189 215)">
            Passenger side
          </text>
        </>
      ) : null}

      {children}
    </svg>
  );
}

/** One numbered mark on the plan. Resolved damage is drawn hollow, so history stays visible without competing. */
export function PlanPin({
  x,
  z,
  number,
  fill,
  resolved,
}: {
  x: number;
  z: number;
  number: number;
  fill: string;
  resolved: boolean;
}) {
  const { cx, cy } = planToSvg(x, z);
  return (
    <g>
      <circle
        cx={cx}
        cy={cy}
        r={8.5}
        fill={resolved ? 'var(--color-ink-950)' : fill}
        stroke={resolved ? 'var(--color-slate-dim)' : 'var(--color-ink-950)'}
        strokeWidth={resolved ? 1.25 : 2}
        strokeDasharray={resolved ? '2 2' : undefined}
      />
      <text
        x={cx}
        y={cy + 3.5}
        textAnchor="middle"
        fontSize={10}
        fontWeight={700}
        className="numeric"
        fill={resolved ? 'var(--color-slate-dim)' : 'var(--color-ink-950)'}
      >
        {number}
      </text>
    </g>
  );
}
