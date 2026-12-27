import { IANAZone } from 'luxon';
import { z } from 'zod';
import { HOME_ZONE } from '../platform/home';

/** The HOME_LOCATION secret. Only `label` is ever published; coordinates go to the weather source and nowhere else. */
export const HomeLocationSchema = z.strictObject({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  timeZone: z.string().refine((z) => IANAZone.isValidZone(z), 'an IANA time zone').default(HOME_ZONE),
  label: z.string().min(1).max(40),
});
export type HomeLocation = z.infer<typeof HomeLocationSchema>;
