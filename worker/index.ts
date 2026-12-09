// `Env` (DB, ASSETS) vem de worker-configuration.d.ts, gerado por `wrangler types`
import allowlist from './sql-allowlist.json';

const ALLOWED_QUERIES = new Set<string>(allowlist);
const MAX_PARAMS = 100;
// D1 aceita até 2 MB por valor; pedidos de material levam imagens em base64 no JSON dos itens
const MAX_STRING_LENGTH = 1_900_000;
const MAX_BODY_BYTES = 4_000_000;

type SqlValue = string | number | null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** Valida e converte os parâmetros vindos do navegador para tipos que o D1 aceita */
function toSqlParams(raw: unknown): SqlValue[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_PARAMS) return null;
  const out: SqlValue[] = [];
  for (const v of raw) {
    if (v === null) out.push(null);
    else if (typeof v === 'boolean') out.push(v ? 1 : 0);
    else if (typeof v === 'number' && Number.isFinite(v)) out.push(v);
    else if (typeof v === 'string' && v.length <= MAX_STRING_LENGTH) out.push(v);
    else return null;
  }
  return out;
}

// O SQLite grava CURRENT_TIMESTAMP como 'YYYY-MM-DD HH:MM:SS' em UTC, sem fuso.
// O app faz new Date(valor), que leria isso como horário local; devolvemos em ISO com 'Z'.
const SQLITE_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/;

function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] =
      typeof value === 'string' && SQLITE_UTC_TIMESTAMP.test(value) ? `${value.replace(' ', 'T')}Z` : value;
  }
  return out;
}

async function handleSql(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const length = Number(request.headers.get('Content-Length') || 0);
  if (length > MAX_BODY_BYTES) return json({ error: 'payload_too_large' }, 413);

  let body: { query?: unknown; params?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }

  const { query } = body;
  if (typeof query !== 'string' || !ALLOWED_QUERIES.has(query)) {
    return json({ error: 'query_not_allowed' }, 403);
  }

  const params = toSqlParams(body.params ?? []);
  if (!params) return json({ error: 'invalid_params' }, 400);

  try {
    const result = await env.DB.prepare(query).bind(...params).all();
    return json({ rows: (result.results as Record<string, unknown>[]).map(normalizeRow) });
  } catch (err) {
    console.error('D1 error', err instanceof Error ? err.message : err, query.slice(0, 120));
    return json({ error: 'db_error' }, 500);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/sql') return handleSql(request, env);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
