import type { z } from 'zod';
import { v3Messages } from '../../shared/validation/v3-messages.js';

export interface RejectedRecord {
  index: number;
  issues: string[];
}

export function parseRecords<S extends z.ZodTypeAny>(
  schema: S,
  items: unknown[],
): { valid: z.infer<S>[]; rejected: RejectedRecord[] } {
  const valid: z.infer<S>[] = [];
  const rejected: RejectedRecord[] = [];
  items.forEach((item, index) => {
    const result = schema.safeParse(item, { error: v3Messages });
    if (result.success) {
      valid.push(result.data);
    } else {
      rejected.push({
        index,
        issues: result.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`),
      });
    }
  });
  return { valid, rejected };
}
