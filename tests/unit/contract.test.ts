import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import {
  competitionEntrySchema,
  matchSchema,
} from '../../src/modules/ingestion/sources/statsbomb/schemas.js';
import { parseRecords } from '../../src/modules/ingestion/validation.js';
import { signDevToken } from '../../src/shared/auth/jwt.js';
import { loadEnv } from '../../src/shared/config/env.js';
import { authConfig, bearer, tokenFor, verifyToken } from '../helpers/auth.js';
import { fakeCache } from '../helpers/fake-cache.js';
import { fakeDb } from '../helpers/fake-db.js';

// Contrato observable de la API: mensajes de validacion y OpenAPI. Protege frente a cambios
// de la libreria de esquemas, que redacta los mensajes y genera el JSON Schema.

let app: FastifyInstance;
let admin: string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let docs: any;

beforeAll(async () => {
  app = buildApp(
    {
      db: fakeDb(),
      cache: fakeCache(),
      verifyToken,
      ingestion: {
        claim: async () => ({ runId: 'unused', claim: 'completed', sourceId: 1 }),
        execute: async () => {
          throw new Error('unused');
        },
      },
    },
    { logLevel: 'silent', rateLimit: false },
  );
  await app.ready();
  admin = await tokenFor(['ADMIN']);
  docs = (await app.inject('/docs/json')).json();
});

afterAll(() => app.close());

async function detailsOf(options: InjectOptions) {
  const res = await app.inject(options);
  expect(res.statusCode).toBe(400);
  expect(res.json().error.code).toBe('VALIDATION_ERROR');
  return res.json().error.details;
}

const post = (payload: string): InjectOptions => ({
  method: 'POST',
  url: '/api/v1/ingestion',
  payload,
  headers: { ...bearer(admin), 'content-type': 'application/json' },
});

const SORTS = "'name' | '-name' | 'country' | '-country' | 'id' | '-id'";

describe('mensajes de validacion', () => {
  it.each([
    ['page=abc', 'page', 'Expected number, received nan'],
    ['page=1.5', 'page', 'Expected integer, received float'],
    ['page=0', 'page', 'Number must be greater than or equal to 1'],
    ['pageSize=101', 'pageSize', 'Number must be less than or equal to 100'],
    ['q=', 'q', 'String must contain at least 1 character(s)'],
    [`q=${'x'.repeat(101)}`, 'q', 'String must contain at most 100 character(s)'],
    ['q=a&q=b', 'q', 'Expected string, received array'],
    ['sort=password', 'sort', `Invalid enum value. Expected ${SORTS}, received 'password'`],
    ['sort=id&sort=name', 'sort', `Expected ${SORTS}, received array`],
  ])('competitions?%s', async (query, path, message) => {
    expect(await detailsOf({ url: `/api/v1/competitions?${query}` })).toEqual([{ path, message }]);
  });

  it('un arreglo donde va texto da solo el error de tipo, aunque incumpla la longitud', async () => {
    const query = Array(101).fill('q=a').join('&');
    expect(await detailsOf({ url: `/api/v1/competitions?${query}` })).toEqual([
      { path: 'q', message: 'Expected string, received array' },
    ]);
    const { rejected } = parseRecords(competitionEntrySchema, [
      { competition_id: 1, season_id: 1, competition_name: 'c', season_name: [] },
    ]);
    expect(rejected[0]?.issues).toEqual(['season_name: Expected string, received array']);
  });

  it('acumula los errores de una misma clave', async () => {
    expect(await detailsOf({ url: '/api/v1/competitions?page=-1.5' })).toEqual([
      { path: 'page', message: 'Expected integer, received float' },
      { path: 'page', message: 'Number must be greater than or equal to 1' },
    ]);
  });

  it('fechas: regex, fecha imposible y rango invertido', async () => {
    expect(await detailsOf({ url: '/api/v1/matches?from=ayer&to=2018-01-01' })).toEqual([
      { path: 'from', message: 'Invalid' },
      { path: 'from', message: 'not a real calendar date' },
      { path: 'to', message: '"from" must not be after "to"' },
    ]);
  });

  it.each([
    [
      '{}',
      [
        ['competitionId', 'Required'],
        ['seasonId', 'Required'],
      ],
    ],
    ['null', [['', 'Expected object, received null']]],
    ['[]', [['', 'Expected object, received array']]],
    [
      '{"competitionId":"43","seasonId":3}',
      [['competitionId', 'Expected number, received string']],
    ],
    ['{"competitionId":0,"seasonId":3}', [['competitionId', 'Number must be greater than 0']]],
    [
      '{"competitionId":43,"seasonId":1e20}',
      [['seasonId', 'Number must be less than or equal to 1000000']],
    ],
    [
      '{"competitionId":43,"seasonId":3,"url":"x","otro":1}',
      [['', "Unrecognized key(s) in object: 'url', 'otro'"]],
    ],
    [
      '{"competitionId":43,"seasonId":3,"idempotencyKey":"a b"}',
      [['idempotencyKey', 'letters, digits and _ : . - only (max 100)']],
    ],
    [
      '{"competitionId":43,"seasonId":3,"idempotencyKey":null}',
      [['idempotencyKey', 'Expected string, received null']],
    ],
  ])('POST ingestion %s', async (payload, expected) => {
    expect(await detailsOf(post(payload))).toEqual(
      expected.map(([path, message]) => ({ path, message })),
    );
  });

  it.each([
    [
      '{"competitionId":43,"seasonId":3,"idempotencyKey":1e999}',
      'idempotencyKey',
      'Expected string, received number',
    ],
    ['1e999', '', 'Expected object, received number'],
    ['{"competitionId":1e999,"seasonId":3}', 'competitionId', 'Expected integer, received float'],
  ])('infinitos: POST ingestion %s', async (payload, path, message) => {
    expect(await detailsOf(post(payload))).toEqual([{ path, message }]);
  });

  it('id de corrida invalido', async () => {
    expect(await detailsOf({ url: '/api/v1/ingestion/abc', headers: bearer(admin) })).toEqual([
      { path: 'id', message: 'Invalid uuid' },
    ]);
  });

  it('acepta un uuid que no cumple la RFC (la BD decide si existe)', async () => {
    const res = await app.inject({
      url: '/api/v1/ingestion/12345678-1234-1234-1234-123456789012',
      headers: bearer(admin),
    });
    expect(res.statusCode).toBe(404);
  });

  it('registros rechazados en la ingesta', () => {
    const { rejected } = parseRecords(matchSchema, [{ match_id: 1.5, match_date: 'x' }]);
    expect(rejected).toEqual([
      {
        index: 0,
        issues: [
          'match_id: Expected integer, received float',
          'match_date: Invalid',
          'match_date: not a real calendar date',
          'home_team: Required',
          'away_team: Required',
        ],
      },
    ]);
  });
});

describe('longitud de texto en unidades UTF-16', () => {
  const emojis = (n: number) => '🏆'.repeat(n); // cada uno mide 2

  it.each([
    ['competitions', 'q'],
    ['competitions', 'country'],
    ['teams', 'q'],
    ['teams', 'country'],
  ])('%s?%s admite 50 emojis y no 51', async (route, key) => {
    const url = (n: number) => `/api/v1/${route}?${key}=${encodeURIComponent(emojis(n))}`;
    expect((await app.inject(url(50))).statusCode).toBe(200);
    expect(await detailsOf({ url: url(51) })).toEqual([
      { path: key, message: 'String must contain at most 100 character(s)' },
    ]);
  });

  it('sub del JWT: 100 emojis si, 101 no', async () => {
    const verify = async (n: number) =>
      verifyToken(await signDevToken(authConfig, { subject: emojis(n), roles: [], ttlSeconds: 60 }));
    await expect(verify(100)).resolves.toMatchObject({ subject: emojis(100) });
    await expect(verify(101)).rejects.toThrow('String must contain at most 200 character(s)');
  });

  it('AUTH_JWT_SECRET: 16 emojis bastan, 15 no', () => {
    const load = (n: number) =>
      loadEnv({
        DATABASE_HOST: 'h',
        DATABASE_NAME: 'n',
        DATABASE_USER: 'u',
        DATABASE_PASSWORD: 'p',
        AUTH_JWT_SECRET: emojis(n),
      });
    expect(load(16).AUTH_JWT_SECRET).toBe(emojis(16));
    expect(() => load(15)).toThrow('AUTH_JWT_SECRET');
  });

  it('/docs/json conserva minLength y maxLength', () => {
    const q = docs.paths['/api/v1/competitions'].get.parameters.find(
      (p: { name: string }) => p.name === 'q',
    );
    expect(q.schema).toMatchObject({ type: 'string', minLength: 1, maxLength: 100 });
  });
});

describe('configuracion', () => {
  it.each([
    'https://IDP.Example.COM/Keys',
    'https://idp.example.com',
    'https://idp.example.com/keys/',
  ])('AUTH_JWKS_URL llega sin modificar: %s', (url) => {
    const env = loadEnv({
      DATABASE_HOST: 'h',
      DATABASE_NAME: 'n',
      DATABASE_USER: 'u',
      DATABASE_PASSWORD: 'p',
      AUTH_JWKS_URL: url,
    });
    expect(env.AUTH_JWKS_URL).toBe(url);
  });
});

describe('/docs/json', () => {
  const parameters = (path: string) =>
    docs.paths[path].get.parameters as Array<{ name: string; required: boolean; schema: unknown }>;
  const parameter = (path: string, name: string) => parameters(path).find((p) => p.name === name);
  const listSchema = () =>
    docs.paths['/api/v1/competitions'].get.responses['200'].content['application/json'].schema;

  it('enteros sin limites que el esquema no declara', () => {
    const { data, pagination } = listSchema().properties;
    expect(data.items.properties.id).toEqual({ type: 'integer' });
    expect(pagination.properties.total).toEqual({ type: 'integer' });
  });

  it('nullable al estilo OpenAPI 3.0', () => {
    expect(listSchema().properties.data.items.properties.country).toEqual({
      type: 'string',
      nullable: true,
    });
  });

  it('exclusiveMinimum booleano', () => {
    expect(parameter('/api/v1/teams/{id}', 'id')?.schema).toEqual({
      type: 'integer',
      exclusiveMinimum: true,
      minimum: 0,
    });
  });

  it('un parametro con default no es obligatorio', () => {
    expect(parameter('/api/v1/competitions', 'page')).toMatchObject({
      required: false,
      schema: { type: 'integer', minimum: 1, maximum: 10_000, default: 1 },
    });
  });

  it('uuid sin pattern', () => {
    expect(parameter('/api/v1/ingestion/{id}', 'id')?.schema).toEqual({
      type: 'string',
      format: 'uuid',
    });
  });
});
