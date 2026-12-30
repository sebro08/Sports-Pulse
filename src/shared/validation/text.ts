import type { z } from 'zod';

/**
 * Maximo medido con `value.length` (unidades UTF-16, como Zod 3): el `.max()` de Zod 4 cuenta
 * code points y aceptaria el doble de emojis. `.meta()` conserva `maxLength` en OpenAPI.
 * El minimo de 1 no necesita esto: vacio es vacio con las dos medidas.
 */
export const maxUnits = <T extends z.ZodString>(base: T, maximum: number) =>
  base
    .refine((v) => v.length <= maximum, `String must contain at most ${maximum} character(s)`)
    .meta({ maxLength: maximum });
