import { z } from 'zod';

const uuid = z.string().uuid();
const isoDate = z.string().datetime({ offset: true }).transform((value) => new Date(value));
const interval = { startsAt: z.iso.datetime(), endsAt: z.iso.datetime() };
export const availabilityQuery = z.object({ clinicId: uuid, serviceId: uuid, from: isoDate, to: isoDate, professionalId: uuid.optional() }).strict();
const slot = z.object({ professionalId: uuid, ...interval });
export const availabilityResponse = z.object({ timezone: z.string(), slots: z.array(slot) });
export const holdBody = z.object({ professionalId: uuid, serviceId: uuid, startsAt: isoDate }).strict();
export const holdResponse = z.object({
  holdId: uuid, confirmationToken: z.string(), expiresAt: z.iso.datetime(), ...interval, timezone: z.string(),
});
export const confirmBody = z.object({ holdId: uuid, patientId: uuid, confirmationToken: z.string().min(16).max(128) }).strict();
export const confirmResponse = z.object({
  appointmentId: uuid, status: z.literal('CONFIRMED'), ...interval, timezone: z.string(), syncStatus: z.literal('NOT_APPLICABLE'),
});

export type Availability = z.input<typeof availabilityQuery>;
export type AvailabilityResult = z.infer<typeof availabilityResponse>;
export type Slot = z.infer<typeof slot>;
export type CreateHold = z.input<typeof holdBody>;
export type Hold = z.infer<typeof holdResponse>;
export type ConfirmAppointment = z.input<typeof confirmBody>;
export type ConfirmedAppointment = z.infer<typeof confirmResponse>;
