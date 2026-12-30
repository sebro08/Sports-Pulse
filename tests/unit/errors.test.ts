import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import { fakeCache } from '../helpers/fake-cache.js';
import { fakeDb } from '../helpers/fake-db.js';

describe('respuesta que no cumple su esquema', () => {
  it('devuelve 500 generico y deja el detalle solo en el log', async () => {
    // La BD entrega un nombre nulo, que teamDetailSchema no admite.
    const row = {
      id: 7,
      name: null,
      country: 'Aland',
      source: 'statsbomb-open-data',
      match_count: '1',
    };
    const app = buildApp(
      { db: fakeDb({ rows: () => [row] }), cache: fakeCache() },
      { logLevel: 'silent', docs: false },
    );
    const logged: unknown[][] = [];
    app.addHook('onRequest', async (req) => {
      vi.spyOn(req.log, 'error').mockImplementation((...args: unknown[]) => void logged.push(args));
    });

    const res = await app.inject({
      url: '/api/v1/teams/7',
      headers: { 'x-request-id': 'serialization-test' },
    });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        requestId: 'serialization-test',
      },
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]![0]).toMatchObject({ err: { issues: [{ path: ['name'] }] } });
    await app.close();
  });
});
