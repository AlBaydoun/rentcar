import type { CountryCode } from '@/lib/domain/types';

/**
 * Formatting for the operations console. Times are shown in the car's own
 * market — a Beirut trip that ends at 12:00 ends at 12:00 Beirut time, whoever
 * is reading it and wherever the server happens to run.
 */

export const MARKET_ZONE: Record<CountryCode, string> = {
  DE: 'Europe/Berlin',
  LB: 'Asia/Beirut',
};

export const MARKET_NAME: Record<CountryCode, string> = { DE: 'Germany', LB: 'Lebanon' };

export function fmtDate(date: Date, country: CountryCode): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: MARKET_ZONE[country] });
}

export function fmtDateTime(date: Date, country: CountryCode): string {
  return date.toLocaleString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: MARKET_ZONE[country],
  });
}

export function fmtKm(km: number): string {
  return `${Math.round(km).toLocaleString('en-GB')} km`;
}

export function fmtHours(hours: number): string {
  const abs = Math.abs(hours);
  if (abs < 1) return `${Math.round(abs * 60)} min`;
  if (abs < 48) return `${Math.round(abs)} h`;
  return `${Math.round(abs / 24)} days`;
}

/** "45 min", "1 h 32 min", "3 h" — the same wording the alert queue uses. */
export function fmtDuration(minutes: number): string {
  const total = Math.round(Math.abs(minutes));
  if (total < 60) return `${total} min`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours >= 48) return `${Math.round(hours / 24)} days`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export function fmtPct(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/** Minor units to a plain amount with the currency's symbol. */
export function fmtMoney(minor: number, currency: 'EUR' | 'USD' | string): string {
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(minor / 100);
}
