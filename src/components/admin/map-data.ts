import { HEALTH_LABELS } from '@/lib/domain/fleet/mechanical';
import type { FleetCar } from '@/lib/server/fleet';
import type { MapCar, MapUrgency } from './FleetMap';

/**
 * Turns assessed cars into the plain data the map draws.
 *
 * A car's position goes to the browser exactly as disclosure allows it and no
 * more precisely: an area-only car is sent as its public area, and a trail is
 * only ever sent for a trip in progress.
 */
export function toMapCars(cars: readonly FleetCar[]): MapCar[] {
  return cars.flatMap((car) => {
    const point = car.position.point;
    if (!point || car.position.precision === 'NONE') return [];

    const urgency: MapUrgency = car.grounded
      ? 'NONE'
      : ((car.alerts[0]?.priority as MapUrgency | undefined) ?? 'NONE');
    const headline = car.grounded
      ? `Grounded — ${car.grounded.reason}`
      : (car.alerts[0]?.title ?? HEALTH_LABELS[car.mechanical.status]);

    return [
      {
        id: car.id,
        label: `${car.make} ${car.model}`,
        plate: car.plate,
        city: car.city,
        country: car.country,
        lat: point.lat,
        lng: point.lng,
        precision: car.position.precision === 'EXACT' ? 'EXACT' : 'AREA',
        state: car.grounded ? 'GROUNDED' : car.onTrip ? 'TRIP' : 'PARKED',
        urgency,
        headline,
        speedKph: car.onTrip && car.ignitionOn ? car.lastSpeedKph : null,
        trail: car.trip?.trail,
        speeding: car.trip?.trace.speeding.map((event) => [event.point.lat, event.point.lng] as const),
      },
    ];
  });
}
