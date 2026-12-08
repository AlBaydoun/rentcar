/**
 * Sends one signed telematics reading for a car, the way a provider's webhook
 * would. Useful for checking an ingest deployment and for moving a car on a
 * development map.
 *
 *   npm run telematics:ping -- <deviceId> [baseUrl]
 *
 * The reading continues from the car's last known state: a few hundred metres
 * further on, a little further on the odometer. Reads TELEMATICS_WEBHOOK_SECRET
 * from the environment.
 */
import { PrismaClient } from '@prisma/client';
import { signTelematics, SIGNATURE_HEADER, TIMESTAMP_HEADER } from '../src/lib/telematics-signature';

async function main() {
  const [deviceId, baseUrl = 'http://localhost:3000'] = process.argv.slice(2);
  const secret = process.env.TELEMATICS_WEBHOOK_SECRET;
  if (!deviceId) throw new Error('Usage: npm run telematics:ping -- <deviceId> [baseUrl]');
  if (!secret) throw new Error('TELEMATICS_WEBHOOK_SECRET is not set.');

  const prisma = new PrismaClient();
  const vehicle = await prisma.vehicle.findUnique({ where: { telematicsId: deviceId } });
  await prisma.$disconnect();
  if (!vehicle) throw new Error(`No car carries unit ${deviceId}.`);

  const lat = (vehicle.lastLat ?? vehicle.areaLat) + 0.002;
  const lng = (vehicle.lastLng ?? vehicle.areaLng) + 0.002;
  const body = JSON.stringify({
    deviceId,
    readings: [
      {
        recordedAt: new Date().toISOString(),
        lat,
        lng,
        speedKph: vehicle.ignitionOn ? 48 : 0,
        odometerKm: vehicle.odometerKm + 1,
        fuelLevel: vehicle.lastFuelLevel ?? 0.6,
        ignitionOn: vehicle.ignitionOn,
        batteryV: vehicle.ignitionOn ? 14.1 : 12.6,
      },
    ],
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const response = await fetch(`${baseUrl}/api/telematics`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [SIGNATURE_HEADER]: signTelematics(body, timestamp, secret),
      [TIMESTAMP_HEADER]: String(timestamp),
    },
    body,
  });
  console.log(response.status, await response.text());
  if (!response.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
