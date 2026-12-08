import { z } from 'zod';
import {
  COUNTRIES,
  DAMAGE_KINDS,
  DAMAGE_SEVERITIES,
  DAMAGE_STATUSES,
  EXTRA_CODES,
  FAULT_SEVERITIES,
  INSURANCE_TIERS,
  SERVICE_KINDS,
  TYRE_SEASONS,
  VEHICLE_PARTS,
} from '@/lib/domain/types';

/** Input schemas shared by server actions and route handlers. */

export const signUpSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Enter your full name').max(120),
    email: z.string().trim().toLowerCase().email('Enter a valid email address'),
    password: z
      .string()
      .min(10, 'Use at least 10 characters')
      .max(200, 'That password is too long'),
    dateOfBirth: z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Enter your date of birth'),
    country: z.enum(COUNTRIES),
    residenceCountry: z.string().trim().length(2, 'Use a two-letter country code').toUpperCase(),
    city: z.string().trim().max(80).optional(),
    intent: z.enum(['RENT', 'HOST', 'BOTH']).default('BOTH'),
  })
  .refine(
    (value) => {
      const age = (Date.now() - Date.parse(value.dateOfBirth)) / (365.25 * 86_400_000);
      return age >= 18;
    },
    { message: 'You must be at least 18 to create an account', path: ['dateOfBirth'] },
  );

export const signInSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password'),
});

export const quoteSchema = z.object({
  vehicleId: z.string().min(1),
  start: z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid pickup date'),
  end: z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid return date'),
  insuranceTier: z.enum(INSURANCE_TIERS),
  extras: z
    .array(z.object({ code: z.enum(EXTRA_CODES), quantity: z.number().int().min(0).max(5) }))
    .max(12)
    .optional(),
  deliveryDistanceKm: z.number().min(0).max(300).optional(),
  crossBorderCountries: z.array(z.string().length(2)).max(8).optional(),
  estimatedKm: z.number().min(0).max(50_000).optional(),
});

export const bookingRequestSchema = quoteSchema.extend({
  message: z.string().trim().max(1_200).optional(),
});

export const ownerDecisionSchema = z.object({
  bookingId: z.string().min(1),
  decision: z.enum(['APPROVE', 'DECLINE', 'REQUEST_DOCUMENTS']),
  note: z.string().trim().max(600).optional(),
});

export const messageSchema = z.object({
  bookingId: z.string().min(1),
  body: z.string().trim().min(1, 'Write a message').max(2_000),
});

export const searchSchema = z.object({
  country: z.enum(COUNTRIES).optional(),
  city: z.string().trim().max(80).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  category: z.string().optional(),
  transmission: z.string().optional(),
  fuelType: z.string().optional(),
  seats: z.coerce.number().int().min(1).max(9).optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  instantBook: z.coerce.boolean().optional(),
  sort: z.enum(['RECOMMENDED', 'PRICE_ASC', 'PRICE_DESC', 'RATING', 'NEWEST']).optional(),
});

export type SignUpInput = z.infer<typeof signUpSchema>;
export type SignInInput = z.infer<typeof signInSchema>;
export type SearchInput = z.infer<typeof searchSchema>;

/** Turns a ZodError into a field -> message map for form rendering. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const output: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    if (!output[key]) output[key] = issue.message;
  }
  return output;
}

/* -------------------------------------------------------------------------- */
/* Inspections and fleet                                                       */
/* -------------------------------------------------------------------------- */

/**
 * A damage marker as the inspection form posts it. Validated because it now
 * feeds the car's permanent damage register, not just one trip's record —
 * whatever the browser sends has to be a real part, severity and position.
 */
export const damageMarkerSchema = z.object({
  id: z.string().min(1).max(64),
  part: z.enum(VEHICLE_PARTS),
  position: z.object({
    x: z.number().finite().min(-5).max(5),
    y: z.number().finite().min(-5).max(5),
    z: z.number().finite().min(-5).max(5),
  }),
  severity: z.enum(DAMAGE_SEVERITIES),
  description: z.string().trim().max(500).default(''),
  preExisting: z.boolean().default(false),
  photoUrls: z.array(z.string().max(500)).max(12).default([]),
});

export const damageMarkersSchema = z.array(damageMarkerSchema).max(60);

const optionalNumber = (min: number, max: number) =>
  z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? undefined : Number(value)),
    z.number().finite().min(min).max(max).optional(),
  );

export const groundVehicleSchema = z.object({
  vehicleId: z.string().min(1),
  reason: z
    .string()
    .trim()
    .min(12, 'Say what is wrong — the owner reads this and has to be able to act on it.')
    .max(600),
});

export const logDamageSchema = z.object({
  vehicleId: z.string().min(1),
  part: z.enum(VEHICLE_PARTS),
  kind: z.enum(DAMAGE_KINDS),
  severity: z.enum(DAMAGE_SEVERITIES),
  sizeCm: optionalNumber(0.1, 400),
  description: z.string().trim().min(4, 'Describe it in a few words.').max(500),
  planX: optionalNumber(-1, 1),
  planZ: optionalNumber(-1, 1),
  /** Attribute to the trip in progress rather than recording it as pre-existing. */
  attributeToTrip: z.preprocess((value) => value === 'on' || value === 'true', z.boolean()),
});

export const damageStatusSchema = z.object({
  damageId: z.string().min(1),
  status: z.enum(DAMAGE_STATUSES),
  repairCost: optionalNumber(0, 10_000_000),
  note: z.string().trim().max(500).optional(),
});

export const faultCodeSchema = z.object({
  code: z.string().trim().min(2).max(12),
  description: z.string().trim().min(2).max(200),
  severity: z.enum(FAULT_SEVERITIES),
});

export const logServiceSchema = z.object({
  vehicleId: z.string().min(1),
  kind: z.enum(SERVICE_KINDS),
  description: z.string().trim().min(4, 'Say what was done.').max(500),
  performedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Enter the date of the work.'),
  odometerKm: z.preprocess((value) => Number(value), z.number().int('Whole kilometres').min(0).max(2_000_000)),
  cost: optionalNumber(0, 10_000_000),
  workshop: z.string().trim().max(120).optional(),
  // Fresh readings taken at the same visit — every one optional.
  tyreFrontLeftMm: optionalNumber(0, 20),
  tyreFrontRightMm: optionalNumber(0, 20),
  tyreRearLeftMm: optionalNumber(0, 20),
  tyreRearRightMm: optionalNumber(0, 20),
  tyreSeason: z.enum(TYRE_SEASONS).optional().or(z.literal('').transform(() => undefined)),
  brakeFrontPct: optionalNumber(0, 100),
  brakeRearPct: optionalNumber(0, 100),
  batteryVolts: optionalNumber(0, 20),
  clearFaults: z.preprocess((value) => value === 'on' || value === 'true', z.boolean()),
});

/** What a telematics provider posts to the ingest endpoint. */
export const telematicsPayloadSchema = z.object({
  deviceId: z.string().trim().min(3).max(64),
  readings: z
    .array(
      z.object({
        recordedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'recordedAt must be an ISO timestamp'),
        lat: z.number().finite().min(-90).max(90),
        lng: z.number().finite().min(-180).max(180),
        speedKph: z.number().finite().min(0).max(400),
        heading: z.number().finite().min(0).max(360).optional(),
        odometerKm: z.number().finite().min(0).max(5_000_000),
        fuelLevel: z.number().finite().min(0).max(1).optional(),
        ignitionOn: z.boolean(),
        batteryV: z.number().finite().min(0).max(30).optional(),
        faultCodes: z.array(faultCodeSchema).max(40).optional(),
      }),
    )
    .min(1)
    .max(500),
});

export type TelematicsPayload = z.infer<typeof telematicsPayloadSchema>;
