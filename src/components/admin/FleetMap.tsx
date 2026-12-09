'use client';

import 'leaflet/dist/leaflet.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Map as LeafletMap, LayerGroup } from 'leaflet';
import { cn } from '@/lib/cn';

/**
 * The fleet on a street map.
 *
 * Shape says what a car is doing; colour says how urgently it needs someone.
 * A car on a trip pulses; a parked car is a dot; a grounded car is a square.
 * A car whose unit has never reported is drawn as what it is — a dashed area
 * at its listing, not a pin pretending to a precision the data does not have.
 *
 * Tiles default to OpenStreetMap's standard layer, darkened in CSS so the map
 * sits in the console instead of glaring out of it. OSM's tile servers are for
 * light use only: production should set NEXT_PUBLIC_MAP_TILE_URL (and
 * NEXT_PUBLIC_MAP_ATTRIBUTION) to a licensed provider, and set
 * NEXT_PUBLIC_MAP_TILES_DARK=true if that provider's style is already dark.
 */

export type MapUrgency = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'NONE';

export interface MapCar {
  readonly id: string;
  readonly label: string;
  readonly plate: string;
  readonly city: string;
  readonly country: 'DE' | 'LB';
  readonly lat: number;
  readonly lng: number;
  readonly precision: 'EXACT' | 'AREA';
  readonly state: 'TRIP' | 'PARKED' | 'GROUNDED';
  readonly urgency: MapUrgency;
  readonly headline: string;
  readonly speedKph: number | null;
  readonly trail?: readonly (readonly [number, number])[];
  readonly speeding?: readonly (readonly [number, number])[];
}

const TILE_URL = process.env.NEXT_PUBLIC_MAP_TILE_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION =
  process.env.NEXT_PUBLIC_MAP_ATTRIBUTION ??
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
/** A light style gets darkened in CSS; an already-dark one is left alone. */
const TILES_ALREADY_DARK = process.env.NEXT_PUBLIC_MAP_TILES_DARK === 'true';

/** Car names come from owners' listings; nothing of theirs goes into the map as markup. */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
  );
}

const AREA_RADIUS_M = 700;

export function FleetMap({
  cars,
  initialMarket,
  showMarkets = true,
  focusId,
  linkToFile = true,
  className,
}: {
  cars: readonly MapCar[];
  initialMarket: 'DE' | 'LB';
  showMarkets?: boolean;
  /** Frame one car (and its trail) instead of a whole market. */
  focusId?: string;
  linkToFile?: boolean;
  className?: string;
}) {
  const node = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const layerRef = useRef<LayerGroup | null>(null);
  const leafletRef = useRef<typeof import('leaflet') | null>(null);
  const [market, setMarket] = useState<'DE' | 'LB'>(initialMarket);
  const [ready, setReady] = useState(false);

  const counts = useMemo(
    () => ({
      DE: cars.filter((car) => car.country === 'DE').length,
      LB: cars.filter((car) => car.country === 'LB').length,
    }),
    [cars],
  );

  // Create the map once. Leaflet touches `window`, so it is loaded in the effect.
  useEffect(() => {
    let cancelled = false;
    import('leaflet').then((L) => {
      if (cancelled || !node.current || mapRef.current) return;
      leafletRef.current = L;
      const map = L.map(node.current, {
        zoomControl: true,
        scrollWheelZoom: false,
        attributionControl: true,
        preferCanvas: false,
      });
      map.attributionControl.setPrefix(false);
      L.tileLayer(TILE_URL, { attribution: ATTRIBUTION, maxZoom: 18 }).addTo(map);
      layerRef.current = L.layerGroup().addTo(map);
      mapRef.current = map;
      setReady(true);
    });
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, []);

  // Draw the cars.
  useEffect(() => {
    const L = leafletRef.current;
    const layer = layerRef.current;
    if (!ready || !L || !layer) return;
    layer.clearLayers();

    for (const car of cars) {
      const popup = `
        <div class="fleet-popup">
          <p class="fleet-popup__title">${escapeHtml(car.label)}</p>
          <p class="fleet-popup__meta">${escapeHtml(car.plate)} · ${escapeHtml(car.city)}${car.speedKph ? ` · ${car.speedKph} km/h` : ''}</p>
          <p class="fleet-popup__line">${escapeHtml(car.headline)}</p>
          ${car.precision === 'AREA' ? '<p class="fleet-popup__note">Approximate — the unit has never reported, so this is the listing area.</p>' : ''}
          ${linkToFile ? `<a class="fleet-popup__link" href="/admin/fleet/${encodeURIComponent(car.id)}">Open car file →</a>` : ''}
        </div>`;

      if (car.trail && car.trail.length > 1) {
        L.polyline(car.trail.map(([lat, lng]) => [lat, lng] as [number, number]), {
          className: 'fleet-trail',
          weight: 2.5,
          interactive: false,
        }).addTo(layer);
        L.circleMarker([car.trail[0][0], car.trail[0][1]], { radius: 3.5, className: 'fleet-trail-start', interactive: false }).addTo(layer);
      }
      // Speeding is a place on the route, not a car — a small hollow ring, so
      // it is never mistaken for a pin in the same yellow.
      for (const [lat, lng] of car.speeding ?? []) {
        L.circleMarker([lat, lng], { radius: 4, className: 'fleet-speeding', interactive: false }).addTo(layer);
      }

      // An area-only car is a dashed ring at every zoom — a geographic circle
      // alone would shrink below a pixel at country scale — plus the true
      // radius, which shows once zoomed in far enough to matter.
      if (car.precision === 'AREA') {
        L.circle([car.lat, car.lng], {
          radius: AREA_RADIUS_M,
          className: `fleet-area fleet-urgency-${car.urgency.toLowerCase()}`,
          weight: 1.25,
          interactive: false,
        }).addTo(layer);
      }

      const icon = L.divIcon({
        className: '',
        html: `<span class="fleet-pin fleet-pin--${car.precision === 'AREA' && car.state !== 'GROUNDED' ? 'area' : car.state.toLowerCase()} fleet-urgency-${car.urgency.toLowerCase()}"><span></span></span>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      L.marker([car.lat, car.lng], { icon, keyboard: true, title: car.label, riseOnHover: true })
        .bindPopup(popup)
        .addTo(layer);
    }
  }, [cars, ready, linkToFile]);

  // Frame the market, or the one car being looked at.
  useEffect(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!ready || !L || !map) return;

    const focus = focusId ? cars.find((car) => car.id === focusId) : undefined;
    if (focus) {
      if (focus.trail && focus.trail.length > 1) {
        map.fitBounds(L.latLngBounds(focus.trail.map(([lat, lng]) => [lat, lng] as [number, number])), { padding: [28, 28], maxZoom: 13 });
      } else {
        map.setView([focus.lat, focus.lng], focus.precision === 'AREA' ? 13 : 14);
      }
      return;
    }

    const inMarket = cars.filter((car) => car.country === market);
    if (inMarket.length === 0) {
      map.setView(market === 'DE' ? [51.1, 10.4] : [33.9, 35.8], market === 'DE' ? 6 : 9);
      return;
    }
    const points: [number, number][] = inMarket.flatMap((car) => [
      [car.lat, car.lng] as [number, number],
      ...(car.trail ?? []).map(([lat, lng]) => [lat, lng] as [number, number]),
    ]);
    map.fitBounds(L.latLngBounds(points), { padding: [36, 36], maxZoom: 12 });
  }, [market, ready, cars, focusId]);

  return (
    <div className={cn('overflow-hidden rounded-lg border border-[var(--hairline)]', className)}>
      {showMarkets ? (
        <div className="flex items-center justify-between gap-3 border-b border-[var(--hairline)] bg-ink-900 px-3 py-2">
          <div role="group" aria-label="Market" className="flex gap-1">
            {(['DE', 'LB'] as const).map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setMarket(code)}
                aria-pressed={market === code}
                className={cn(
                  'rounded-xs px-3 py-1.5 text-[12.5px] transition-colors',
                  market === code ? 'bg-ink-800 text-chalk' : 'text-mist hover:text-chalk',
                )}
              >
                {code === 'DE' ? 'Germany' : 'Lebanon'}
                <span className="numeric ml-1.5 text-slate-dim">{counts[code]}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div ref={node} data-dark-tiles={TILES_ALREADY_DARK ? 'true' : undefined} className="fleet-map h-full min-h-[320px] w-full" />
      <div className="border-t border-[var(--hairline)] bg-ink-900 px-3 py-2.5">
        <MapLegend />
      </div>
    </div>
  );
}

function MapLegend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px] text-slate-dim" aria-label="Map key">
      <li className="flex items-center gap-1.5">
        <span className="fleet-key fleet-key--trip" aria-hidden /> On a trip
      </li>
      <li className="flex items-center gap-1.5">
        <span className="fleet-key fleet-key--parked" aria-hidden /> Parked
      </li>
      <li className="flex items-center gap-1.5">
        <span className="fleet-key fleet-key--area" aria-hidden /> Approximate
      </li>
      <li className="flex items-center gap-1.5">
        <span className="fleet-key fleet-key--grounded" aria-hidden /> Grounded
      </li>
      <li className="flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-full bg-danger" aria-hidden /> Act now
      </li>
      <li className="flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-full bg-warn" aria-hidden /> Today
      </li>
    </ul>
  );
}
