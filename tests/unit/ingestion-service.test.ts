import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { changedData, executeRun } from '../../src/modules/ingestion/service.js';
import { fakeDb } from '../helpers/fake-db.js';

const catalog = [
  { competition_id: 43, season_id: 3, competition_name: 'Test Cup', season_name: '2018' },
];
const matches = [
  {
    match_id: 1,
    match_date: '2018-06-14',
    home_score: 5,
    away_score: 0,
    home_team: { home_team_id: 7, home_team_name: 'Team A' },
    away_team: { away_team_id: 8, away_team_name: 'Team B' },
  },
];

const run = { runId: 'run-1', claim: 'started' as const, sourceId: 1 };
const params = { competitionId: 43, seasonId: 3 };
const fetchJson = async (url: string) => (url.endsWith('competitions.json') ? catalog : matches);

/** Pool falso: la transaccion y las consultas sueltas quedan en el mismo registro, en orden. */
function fakePool(failOn?: (text: string, values?: unknown[]) => boolean) {
  const db = fakeDb({
    rows: (text, values) => {
      if (failOn?.(text, values)) throw new Error('connection lost');
      return [{ id: 1 }];
    },
  });
  const pool = { query: db.query, connect: async () => ({ query: db.query, release() {} }) };
  const sql = () => db.calls.map((c) => c.text.trim());
  const runUpdates = () => db.calls.filter((c) => c.text.includes('UPDATE ingestion_runs'));
  return { pool: pool as unknown as Pool, sql, runUpdates };
}

describe('executeRun(): datos y estado de la corrida', () => {
  it('cierra la corrida DENTRO de la transaccion de los datos (antes del COMMIT)', async () => {
    const { pool, sql, runUpdates } = fakePool();
    const result = await executeRun(pool, run, params, { fetchJson });

    expect(result.status).toBe('COMPLETED');
    expect(runUpdates()).toHaveLength(1);
    const close = sql().findIndex((t) => t.startsWith('UPDATE ingestion_runs'));
    expect(close).toBeGreaterThan(sql().indexOf('BEGIN'));
    expect(close).toBeLessThan(sql().indexOf('COMMIT'));
  });

  it('si el cierre falla, se deshacen tambien los datos: FAILED y nada que invalidar', async () => {
    const { pool, sql, runUpdates } = fakePool(
      (text, values) => text.includes('UPDATE ingestion_runs') && values?.[1] === 'COMPLETED',
    );
    const result = await executeRun(pool, run, params, { fetchJson });

    expect(result.status).toBe('FAILED');
    expect(changedData(result)).toBe(false);
    expect(sql()).toContain('ROLLBACK');
    expect(sql()).not.toContain('COMMIT');
    expect(runUpdates().at(-1)?.values?.[1]).toBe('FAILED');
  });

  it('marcar FAILED solo afecta a corridas RUNNING (no pisa un COMMIT que si llego)', async () => {
    const { pool, runUpdates } = fakePool((text) => text === 'COMMIT');
    await executeRun(pool, run, params, { fetchJson });

    const failed = runUpdates().at(-1);
    expect(failed?.values?.[1]).toBe('FAILED');
    expect(failed?.text).toContain("status = 'RUNNING'");
  });
});
