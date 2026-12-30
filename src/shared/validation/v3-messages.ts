import type { z } from 'zod';

/**
 * Los mensajes de validacion son parte del contrato de la API: se conservan los de Zod 3.
 * Se pasa POR LLAMADA (`safeParse(data, { error: v3Messages })`), no con `z.config`; un mensaje
 * declarado en el esquema tiene prioridad. Devolver `undefined` deja el mensaje de Zod.
 */
const typeName = (input: unknown): string => {
  if (Number.isNaN(input)) return 'nan';
  if (input === null) return 'null';
  if (Array.isArray(input)) return 'array';
  if (input instanceof Date) return 'date';
  return typeof input;
};

const oneOf = (values: readonly unknown[]) => values.map((v) => `'${String(v)}'`).join(' | ');

export const v3Messages: z.core.$ZodErrorMap = (issue) => {
  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined) return 'Required';
      // Zod 4 rechaza los infinitos como tipo; todos los numeros de la API son enteros.
      if (issue.expected === 'number' && (issue.input === Infinity || issue.input === -Infinity)) {
        return 'Expected integer, received float';
      }
      return `Expected ${issue.expected}, received ${typeName(issue.input)}`;
    case 'invalid_value':
      if (issue.input === undefined) return 'Required';
      return typeof issue.input === 'string'
        ? `Invalid enum value. Expected ${oneOf(issue.values)}, received '${issue.input}'`
        : `Expected ${oneOf(issue.values)}, received ${typeName(issue.input)}`;
    case 'too_small':
      if (issue.origin === 'string') {
        return `String must contain at least ${issue.minimum} character(s)`;
      }
      return `Number must be greater than ${issue.inclusive ? 'or equal to ' : ''}${issue.minimum}`;
    case 'too_big':
      if (issue.origin === 'string') {
        return `String must contain at most ${issue.maximum} character(s)`;
      }
      return `Number must be less than ${issue.inclusive ? 'or equal to ' : ''}${issue.maximum}`;
    case 'invalid_format':
      if (issue.format === 'regex') return 'Invalid';
      if (issue.format === 'guid') return 'Invalid uuid';
      return undefined;
    case 'unrecognized_keys':
      return `Unrecognized key(s) in object: ${issue.keys.map((k) => `'${k}'`).join(', ')}`;
    default:
      return undefined;
  }
};

/**
 * Para `.min()` de texto (para el maximo, `maxUnits` en text.ts): en Zod 4 los checks de longitud corren aunque falle el tipo
 * (un arreglo tiene `length`) y anadirian un error que Zod 3 no daba.
 * El tipo de los parametros no declara `when` (en ejecucion si se aplica; lo cubre el test de
 * contrato); `abort: false`, el valor por defecto, permite que TypeScript acepte el objeto.
 */
export const onlyStrings = {
  abort: false,
  when: (payload: { value: unknown }) => typeof payload.value === 'string',
};
