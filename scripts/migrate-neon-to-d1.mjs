// Copia todos os dados do Neon (Postgres) para o Cloudflare D1.
//
// Uso:
//   NEON_DATABASE_URL='postgresql://...' node scripts/migrate-neon-to-d1.mjs --local    # D1 local (wrangler dev)
//   NEON_DATABASE_URL='postgresql://...' node scripts/migrate-neon-to-d1.mjs --remote   # D1 de produção
//
// Lê o Neon só com SELECT (não altera nada lá). No D1 usa INSERT OR REPLACE, então pode ser
// rodado de novo: a última execução vence. Rode as migrações antes (wrangler d1 migrations apply).
import { neon } from '@neondatabase/serverless';
import { writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TABLES = [
  'campaign_counters',
  'supporters_log',
  'campaign_settings',
  'materials_catalog',
  'material_requests',
  'teleprompter_scripts',
  'campaign_agenda_users',
  'campaign_agenda_events',
  'campaign_agenda_push_subscriptions',
  'campaign_agenda_tasks',
  'campaign_videos',
  'campaign_visitas',
];

/** Converte um valor do Postgres em literal SQLite */
export function toSqliteLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  // Mesmo formato que CURRENT_TIMESTAMP do SQLite (UTC), para ordenar datas corretamente
  if (value instanceof Date) return `'${value.toISOString().replace('T', ' ').slice(0, 19)}'`;
  if (typeof value === 'object') return `'${JSON.stringify(value).replaceAll("'", "''")}'`; // JSONB
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function buildInsert(table, row) {
  const cols = Object.keys(row);
  const values = cols.map((c) => toSqliteLiteral(row[c]));
  return `INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${values.join(', ')});`;
}

// O D1 recusa comandos SQL acima de 100 KB. Textos grandes (ex.: imagens em base64 dentro do JSON
// dos pedidos) entram vazios no INSERT e são completados com UPDATE ... || 'pedaço'.
const MAX_INLINE_CHARS = 40_000;

/** Comandos para gravar uma linha, quebrando valores grandes em pedaços abaixo do limite do D1 */
export function buildStatements(table, row) {
  const pk = 'id' in row ? 'id' : 'key';
  const inline = {};
  const big = [];
  for (const [col, value] of Object.entries(row)) {
    const text = typeof value === 'string' ? value : value && typeof value === 'object' && !(value instanceof Date) ? JSON.stringify(value) : null;
    if (text !== null && text.length > MAX_INLINE_CHARS) {
      inline[col] = '';
      big.push([col, text]);
    } else {
      inline[col] = value;
    }
  }
  const statements = [buildInsert(table, inline)];
  for (const [col, text] of big) {
    for (let i = 0; i < text.length; i += MAX_INLINE_CHARS) {
      const piece = toSqliteLiteral(text.slice(i, i + MAX_INLINE_CHARS));
      statements.push(`UPDATE ${table} SET ${col} = ${col} || ${piece} WHERE ${pk} = ${toSqliteLiteral(row[pk])};`);
    }
  }
  return statements;
}

async function main() {
  const target = process.argv.includes('--remote') ? '--remote' : process.argv.includes('--local') ? '--local' : null;
  const url = process.env.NEON_DATABASE_URL;
  if (!target || !url) {
    console.error("Uso: NEON_DATABASE_URL='postgresql://...' node scripts/migrate-neon-to-d1.mjs --local|--remote");
    process.exit(1);
  }

  const sql = neon(url);
  const lines = [];
  const counts = {};
  for (const table of TABLES) {
    const rows = await sql.query(`SELECT * FROM "${table}" ORDER BY 1`);
    counts[table] = rows.length;
    for (const row of rows) lines.push(...buildStatements(table, row));
  }

  const root = join(fileURLToPath(import.meta.url), '..', '..');
  const dir = join(root, '.wrangler', 'tmp');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'neon-to-d1.sql');
  writeFileSync(file, lines.join('\n') + '\n');
  console.table(counts);

  // shell: true para achar o npx no Windows; argumentos são fixos (o caminho vai entre aspas por ter espaços)
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', target, '--file', `"${file}"`, '-y'], {
    cwd: root,
    stdio: 'inherit',
    shell: true,
  });
  console.log(`Cópia concluída (${target}).`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
