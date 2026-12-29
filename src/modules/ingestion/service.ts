import type { Pool } from 'pg';
import type { Queryable } from '../../shared/database/queryable.js';
import { fetchJson } from './http.js';
import {
  ensureSource,
  finishRun,
  startRun,
  upsertCompetition,
  upsertMatch,
  upsertSeason,
  upsertTeam,
  type RunClaim,
  type RunStatus,
} from './repository.js';
import { competitionsUrl, matchesUrl } from './sources/statsbomb/client.js';
import { toKickoff, toMatchStatus } from './sources/statsbomb/mapper.js';
import { competitionEntrySchema, matchSchema, type StatsBombMatch } from './sources/statsbomb/schemas.js';
import { parseRecords } from './validation.js';

export const STATSBOMB_SOURCE = { code: 'statsbomb-open-data', name: 'StatsBomb Open Data' };

export interface IngestParams {
  competitionId: number;
  seasonId: number;
  idempotencyKey?: string;
  /** Quien lanza la corrida (sub del token o 'cli'); queda guardado para auditoria. */
  triggeredBy?: string;
}

export interface IngestDeps {
  fetchJson?: typeof fetchJson;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

export interface IngestResult {
  runId: string;
  status: RunStatus;
  processed: number;
  rejected: number;
  skipped: boolean;
  error?: string;
}

export interface ClaimedRun {
  runId: string;
  claim: RunClaim;
  sourceId: number;
}

/** Paso 1 (rapido): registra/reclama la corrida en la BD. Decide si hay que ejecutar o no. */
export async function claimRun(db: Queryable, params: IngestParams): Promise<ClaimedRun> {
  const { competitionId, seasonId } = params;
  const sourceId = await ensureSource(db, STATSBOMB_SOURCE.code, STATSBOMB_SOURCE.name);
  const key =
    params.idempotencyKey ??
    `statsbomb:c${competitionId}:s${seasonId}:${new Date().toISOString().slice(0, 10)}`;
  const run = await startRun(db, sourceId, key, params.triggeredBy ?? 'unknown');
  return { runId: run.id, claim: run.claim, sourceId };
}

/** Paso 2 (lento): descarga, valida y persiste. Solo se llama si `claim === 'started'`. */
export async function executeRun(
  pool: Pool,
  run: ClaimedRun,
  params: IngestParams,
  deps: IngestDeps = {},
): Promise<IngestResult> {
  const get = deps.fetchJson ?? fetchJson;
  const log = deps.log ?? (() => {});
  const { competitionId, seasonId } = params;
  const { runId, sourceId } = run;
  log('run started', { runId, triggeredBy: params.triggeredBy });

  try {
    const catalog = await get(competitionsUrl());
    if (!Array.isArray(catalog)) throw new Error('competitions.json is not an array');
    const { valid: entries } = parseRecords(competitionEntrySchema, catalog);
    const entry = entries.find(
      (e) => e.competition_id === competitionId && e.season_id === seasonId,
    );
    if (!entry) {
      throw new Error(`competition ${competitionId} / season ${seasonId} not found in catalog`);
    }

    const raw = await get(matchesUrl(competitionId, seasonId));
    if (!Array.isArray(raw)) throw new Error('matches file is not an array');
    const { valid, rejected } = parseRecords(matchSchema, raw);
    for (const r of rejected) log('record rejected', { index: r.index, issues: r.issues });

    if (valid.length === 0 && rejected.length > 0) {
      throw new Error(`all ${rejected.length} match records were rejected`);
    }

    const status: RunStatus = rejected.length > 0 ? 'PARTIAL' : 'COMPLETED';
    await persist(pool, sourceId, runId, entry, valid, { status, rejected: rejected.length });
    log('run finished', { runId, status, processed: valid.length, rejected: rejected.length });
    return { runId, status, processed: valid.length, rejected: rejected.length, skipped: false };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await finishRun(pool, runId, 'FAILED', 0, 0, message);
    log('run failed', { runId, error: message });
    return { runId, status: 'FAILED', processed: 0, rejected: 0, skipped: false, error: message };
  }
}

/**
 * ¿La corrida escribio datos? (COMPLETED o PARTIAL, ya con COMMIT hecho). Si es asi, el que
 * la ejecuto debe invalidar el cache del catalogo. FAILED hizo ROLLBACK y una corrida
 * omitida no toco nada: en ambos casos el cache sigue siendo valido.
 */
export function changedData(result: IngestResult): boolean {
  return !result.skipped && (result.status === 'COMPLETED' || result.status === 'PARTIAL');
}

/** Corrida completa y sincrona (la usa el CLI): reclamar + ejecutar. */
export async function ingestStatsBomb(
  pool: Pool,
  params: IngestParams,
  deps: IngestDeps = {},
): Promise<IngestResult> {
  const log = deps.log ?? (() => {});
  const run = await claimRun(pool, params);
  if (run.claim !== 'started') {
    log(`run ${run.claim} for this idempotency key, skipping`, { runId: run.runId });
    const status: RunStatus = run.claim === 'completed' ? 'COMPLETED' : 'RUNNING';
    return { runId: run.runId, status, processed: 0, rejected: 0, skipped: true };
  }
  return executeRun(pool, run, params, deps);
}

/** Lo que necesitan las rutas HTTP: inyectable, para probarlas sin BD ni red. */
export interface IngestionRunner {
  claim(params: IngestParams): Promise<ClaimedRun>;
  execute(run: ClaimedRun, params: IngestParams): Promise<IngestResult>;
}

export function createIngestionRunner(pool: Pool, deps: IngestDeps = {}): IngestionRunner {
  return {
    claim: (params) => claimRun(pool, params),
    execute: (run, params) => executeRun(pool, run, params, deps),
  };
}

async function persist(
  pool: Pool,
  sourceId: number,
  runId: string,
  entry: { competition_id: number; season_id: number; competition_name: string; season_name: string; country_name?: string | null | undefined },
  matches: StatsBombMatch[],
  outcome: { status: RunStatus; rejected: number },
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const competitionDbId = await upsertCompetition(
      client,
      sourceId,
      String(entry.competition_id),
      entry.competition_name,
      entry.country_name ?? null,
    );
    const seasonDbId = await upsertSeason(
      client,
      competitionDbId,
      String(entry.season_id),
      entry.season_name,
    );

    const teamIds = new Map<number, number>();
    const teamId = async (externalId: number, name: string, country: string | null) => {
      const cached = teamIds.get(externalId);
      if (cached !== undefined) return cached;
      const id = await upsertTeam(client, sourceId, String(externalId), name, country);
      teamIds.set(externalId, id);
      return id;
    };

    for (const m of matches) {
      const homeTeamId = await teamId(
        m.home_team.home_team_id,
        m.home_team.home_team_name,
        m.home_team.country?.name ?? null,
      );
      const awayTeamId = await teamId(
        m.away_team.away_team_id,
        m.away_team.away_team_name,
        m.away_team.country?.name ?? null,
      );
      await upsertMatch(client, {
        seasonId: seasonDbId,
        externalId: String(m.match_id),
        homeTeamId,
        awayTeamId,
        kickoffAt: toKickoff(m.match_date, m.kick_off),
        status: toMatchStatus(m),
        homeScore: m.home_score ?? null,
        awayScore: m.away_score ?? null,
        runId,
      });
    }
    // La corrida se cierra en la MISMA transaccion que sus datos: o quedan los dos, o ninguno.
    // Asi nunca hay datos guardados con una corrida marcada FAILED (y cache sin invalidar).
    await finishRun(client, runId, outcome.status, matches.length, outcome.rejected);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
