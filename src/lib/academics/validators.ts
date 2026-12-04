import { z } from "zod";

const uuidSchema = z.string().uuid();
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, "Use HH:MM format");
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format");
const cidrSchema = z
  .string()
  .regex(
    /^(\d{1,3}\.){3}\d{1,3}(\/([0-9]|[1-2][0-9]|3[0-2]))?$/,
    "Must be a valid IPv4 address or CIDR (e.g. 10.20.1.0/24)",
  );

export const venueCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  building: z.string().trim().min(2).max(120),
  capacity: z.coerce.number().int().min(1).max(5000),
  lat: z.coerce.number().min(-90).max(90).nullable().optional(),
  lng: z.coerce.number().min(-180).max(180).nullable().optional(),
  tolerance_m: z.coerce.number().int().min(10).max(2000).default(50),
  network_cidrs: z.array(cidrSchema).default([]),
  proximity_policy: z
    .object({
      mode: z.enum(["standard", "strict_network", "campus_geofence"]).default("standard"),
      requireNetworkForHigh: z.boolean().default(false),
    })
    .passthrough()
    .default({ mode: "standard", requireNetworkForHigh: false }),
});

export const venueUpdateSchema = venueCreateSchema.partial();

export const courseCreateSchema = z.object({
  code: z
    .string()
    .trim()
    .min(3)
    .max(20)
    .transform((v) => v.toUpperCase()),
  title: z.string().trim().min(3).max(200),
  units: z.coerce.number().int().min(0).max(12),
  level: z.coerce.number().int().refine((v) => [100, 200, 300, 400, 500, 600].includes(v), {
    message: "Level must be 100, 200, 300, 400, 500, or 600",
  }),
  department_id: uuidSchema,
  is_general: z.boolean().default(false),
});

export const courseUpdateSchema = courseCreateSchema.partial();

export const offeringCreateSchema = z.object({
  course_id: uuidSchema,
  session_id: uuidSchema,
  semester_id: uuidSchema,
  section: z.string().trim().min(1).max(16).default("A"),
  status: z.enum(["active", "archived", "cancelled"]).default("active"),
  lecturer_ids: z.array(uuidSchema).optional(),
});

export const offeringUpdateSchema = z.object({
  section: z.string().trim().min(1).max(16).optional(),
  status: z.enum(["active", "archived", "cancelled"]).optional(),
  lecturer_ids: z.array(uuidSchema).optional(),
});

export const slotCreateSchema = z
  .object({
    offering_id: uuidSchema,
    venue_id: uuidSchema,
    lecturer_id: uuidSchema,
    weekday: z.coerce.number().int().min(0).max(6),
    start_time: timeSchema,
    end_time: timeSchema,
    valid_from: dateSchema,
    valid_to: dateSchema,
  })
  .refine((d) => d.end_time > d.start_time, {
    message: "end_time must be after start_time",
    path: ["end_time"],
  })
  .refine((d) => d.valid_to >= d.valid_from, {
    message: "valid_to must be on or after valid_from",
    path: ["valid_to"],
  });

export const slotUpdateSchema = z.object({
  venue_id: uuidSchema.optional(),
  lecturer_id: uuidSchema.optional(),
  weekday: z.coerce.number().int().min(0).max(6).optional(),
  start_time: timeSchema.optional(),
  end_time: timeSchema.optional(),
  valid_from: dateSchema.optional(),
  valid_to: dateSchema.optional(),
});

export const registrationCreateSchema = z.object({
  offering_id: uuidSchema,
  student_id: uuidSchema,
  status: z.enum(["registered", "dropped", "deferred"]).default("registered"),
  source: z.string().trim().min(1).max(64).default("admin_manual"),
  registration_type: z.enum(["normal", "carryover", "elective", "general"]).default("normal"),
});
