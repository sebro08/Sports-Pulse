import type { z } from 'zod';

/**
 * Entero sin `.int()`: en Zod 4 `.int()` aborta los demas checks, rechaza por encima de 2^53
 * y anade minimo/maximo al JSON Schema. Los limites van en `limits` para que se reporten despues
 * del error de entero; `.meta()` va al final para que OpenAPI publique `integer`.
 */
export const int = <T extends z.ZodNumber | z.ZodCoercedNumber>(
  base: T,
  limits: (n: T) => T = (n) => n,
) =>
  limits(base.refine(Number.isInteger, 'Expected integer, received float') as T).meta({
    type: 'integer',
  });
