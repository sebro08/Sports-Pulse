import { z } from 'zod';
import { int } from '../../../../shared/validation/int.js';
import { onlyStrings } from '../../../../shared/validation/v3-messages.js';

export const competitionEntrySchema = z.object({
  competition_id: int(z.number(), (n) => n.positive()),
  season_id: int(z.number(), (n) => n.positive()),
  country_name: z.string().nullish(),
  competition_name: z.string().min(1, onlyStrings),
  season_name: z.string().min(1, onlyStrings),
});
export type CompetitionEntry = z.infer<typeof competitionEntrySchema>;

const isRealDate = (d: string): boolean => {
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};
const dateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isRealDate, 'not a real calendar date');

export const matchSchema = z
  .object({
    match_id: int(z.number(), (n) => n.positive()),
    match_date: dateString,
    kick_off: z
      .string()
      .regex(/^\d{2}:\d{2}:\d{2}(\.\d+)?$/)
      .nullish(),
    home_score: int(z.number(), (n) => n.min(0)).nullish(),
    away_score: int(z.number(), (n) => n.min(0)).nullish(),
    home_team: z.object({
      home_team_id: int(z.number(), (n) => n.positive()),
      home_team_name: z.string().min(1, onlyStrings),
      country: z.object({ name: z.string() }).nullish(),
    }),
    away_team: z.object({
      away_team_id: int(z.number(), (n) => n.positive()),
      away_team_name: z.string().min(1, onlyStrings),
      country: z.object({ name: z.string() }).nullish(),
    }),
  })
  .refine((m) => m.home_team.home_team_id !== m.away_team.away_team_id, {
    message: 'home and away team must differ',
  });
export type StatsBombMatch = z.infer<typeof matchSchema>;
