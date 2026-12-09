import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui';
import type { AlertPriority } from '@/lib/domain/fleet/alerts';
import type { HealthStatus } from '@/lib/domain/fleet/mechanical';
import { HEALTH_LABELS } from '@/lib/domain/fleet/mechanical';
import type { DeviceState } from '@/lib/domain/fleet/telemetry';
import { DEVICE_STATE_LABELS } from '@/lib/domain/fleet/telemetry';
import type { DamageSeverity, DamageStatus } from '@/lib/domain/types';
import { DAMAGE_STATUS_LABELS, SHORT_SEVERITY } from '@/lib/domain/fleet/damage';

/**
 * The console's status vocabulary.
 *
 * Colour carries urgency and nothing else: red is "act now", yellow is "today",
 * and everything that merely needs doing this week stays neutral. Amber stays
 * the colour of the primary action, and steel and cedar stay the colours of
 * the two markets — neither is borrowed to mean a status here.
 */

export function HealthBadge({ status, grounded }: { status: HealthStatus; grounded?: boolean }) {
  if (grounded) return <Badge tone="neutral">Grounded</Badge>;
  const tone = status === 'UNSAFE' ? 'danger' : status === 'ATTENTION' ? 'warn' : 'success';
  return <Badge tone={tone}>{HEALTH_LABELS[status]}</Badge>;
}

export function DeviceMark({ state, className }: { state: DeviceState; className?: string }) {
  const dot = {
    LIVE: 'bg-success',
    RECENT: 'bg-mist',
    STALE: 'bg-warn',
    OFFLINE: 'bg-danger',
    NO_DEVICE: 'border border-slate-dim',
  }[state];
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-[12px] text-mist', className)}>
      <span className={cn('h-1.5 w-1.5 rounded-full', dot)} aria-hidden />
      {DEVICE_STATE_LABELS[state]}
    </span>
  );
}

export const PRIORITY_TONE: Record<AlertPriority, 'danger' | 'warn' | 'neutral'> = {
  CRITICAL: 'danger',
  HIGH: 'warn',
  MEDIUM: 'neutral',
};

/** The one colour per severity used on the damage plan and in the register. */
export const SEVERITY_FILL: Record<DamageSeverity, string> = {
  COSMETIC: 'var(--color-mist)',
  MINOR: 'var(--color-warn)',
  MODERATE: 'oklch(0.79 0.15 50)',
  MAJOR: 'var(--color-danger)',
  STRUCTURAL: 'oklch(0.66 0.2 25)',
};

export function SeverityMark({ severity }: { severity: DamageSeverity }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12.5px] text-chalk">
      <span className="h-2 w-2 rounded-full" style={{ background: SEVERITY_FILL[severity] }} aria-hidden />
      {SHORT_SEVERITY[severity]}
    </span>
  );
}

export function DamageStatusBadge({ status }: { status: DamageStatus }) {
  const tone = status === 'OPEN' ? 'warn' : status === 'UNDER_CLAIM' ? 'amber' : 'neutral';
  return <Badge tone={tone}>{DAMAGE_STATUS_LABELS[status]}</Badge>;
}

/**
 * A measured quantity against its limit. The fill changes colour only when the
 * reading crosses a line that matters; a bar that is merely "high" stays
 * neutral, because high is not a problem until it is.
 */
export function Meter({
  value,
  tone = 'neutral',
  marker,
  label,
  className,
}: {
  /** 0-1, values above 1 render full. */
  value: number;
  tone?: 'neutral' | 'warn' | 'danger' | 'success';
  /** 0-1 position of a projection tick. */
  marker?: number | null;
  label: string;
  className?: string;
}) {
  const fill = {
    neutral: 'bg-mist',
    warn: 'bg-warn',
    danger: 'bg-danger',
    success: 'bg-success',
  }[tone];
  return (
    <div
      className={cn('relative h-1.5 w-full rounded-full bg-ink-800', className)}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(Math.min(1, Math.max(0, value)) * 100)}
    >
      <div
        className={cn('h-full rounded-full', fill)}
        style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }}
      />
      {marker !== null && marker !== undefined ? (
        <span
          className="absolute -top-1 h-3.5 w-px bg-chalk"
          style={{ left: `${Math.min(100, Math.max(0, marker * 100))}%` }}
          aria-hidden
        />
      ) : null}
    </div>
  );
}
