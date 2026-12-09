import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractSqlTemplates, hasPlaceholderInsideQuotes } from '../scripts/gen-sql-allowlist.mjs';
import { toSqliteLiteral, buildInsert, buildStatements } from '../scripts/migrate-neon-to-d1.mjs';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function listSourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return listSourceFiles(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

test('extractSqlTemplates troca interpolações (com chaves e ?? aninhados) por ?', () => {
  const src = 'const a = sql`SELECT * FROM t WHERE id = ${obj.fn({ x: 1 })} AND b = ${v ?? null};`;';
  assert.deepEqual(
    extractSqlTemplates(src).map((t) => t.text),
    ['SELECT * FROM t WHERE id = ? AND b = ?;']
  );
});

test('extractSqlTemplates gera o mesmo texto que o sql do app envia (strings.raw.join("?"))', () => {
  const tag = (strings) => strings.raw.join('?');
  const id = 1;
  const runtime = tag`UPDATE t SET a = 1
      WHERE id = ${id};`;
  const extracted = extractSqlTemplates('x = sql`UPDATE t SET a = 1\n      WHERE id = ${id};`')[0].text;
  assert.equal(extracted, runtime);
});

test('hasPlaceholderInsideQuotes só acusa ? dentro de literal', () => {
  assert.equal(hasPlaceholderInsideQuotes("WHERE a = 'x' AND b = ? AND c = 'y'"), false);
  assert.equal(hasPlaceholderInsideQuotes("WHERE a = '?'"), true);
  assert.equal(hasPlaceholderInsideQuotes("WHERE a = 'it''s' AND b = ?"), false);
});

test('worker/sql-allowlist.json está atualizado com as consultas do código (rode npm run sql:allowlist)', () => {
  const fromSource = new Set();
  for (const file of listSourceFiles(path.join(rootDir, 'src'))) {
    for (const { text } of extractSqlTemplates(readFileSync(file, 'utf8'))) fromSource.add(text);
  }
  const allowlist = JSON.parse(readFileSync(path.join(rootDir, 'worker', 'sql-allowlist.json'), 'utf8'));
  assert.deepEqual(allowlist, [...fromSource].sort());
});

test('nenhuma consulta do app altera schema (isso é só via migrations/)', () => {
  const allowlist = JSON.parse(readFileSync(path.join(rootDir, 'worker', 'sql-allowlist.json'), 'utf8'));
  for (const q of allowlist) assert.doesNotMatch(q, /\b(CREATE|ALTER|DROP|PRAGMA)\b/i, q.slice(0, 80));
});

test('nenhuma consulta usa sintaxe exclusiva do Postgres', () => {
  const allowlist = JSON.parse(readFileSync(path.join(rootDir, 'worker', 'sql-allowlist.json'), 'utf8'));
  for (const q of allowlist) assert.doesNotMatch(q, /to_char|::\w+|ILIKE|NOW\(\)|INTERVAL|jsonb/i, q.slice(0, 80));
});

test('o navegador não tem mais credencial do banco', () => {
  for (const file of listSourceFiles(path.join(rootDir, 'src'))) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /postgres(ql)?:\/\//, file);
  }
});

test('toSqliteLiteral converte tipos do Postgres para SQLite', () => {
  assert.equal(toSqliteLiteral(null), 'NULL');
  assert.equal(toSqliteLiteral(true), '1');
  assert.equal(toSqliteLiteral(false), '0');
  assert.equal(toSqliteLiteral(42), '42');
  assert.equal(toSqliteLiteral("d'água"), "'d''água'");
  // Mesmo formato do CURRENT_TIMESTAMP do SQLite, em UTC
  assert.equal(toSqliteLiteral(new Date('2026-12-09T19:29:05.123Z')), "'2026-12-09 19:29:05'");
  assert.equal(toSqliteLiteral([{ id: 'a', q: 2 }]), `'[{"id":"a","q":2}]'`);
});

test('buildInsert monta INSERT OR REPLACE com colunas na ordem da linha', () => {
  assert.equal(
    buildInsert('t', { id: 1, name: 'x', ok: true }),
    "INSERT OR REPLACE INTO t (id, name, ok) VALUES (1, 'x', 1);"
  );
});

test('buildStatements quebra textos grandes em comandos abaixo do limite de 100 KB do D1', () => {
  const big = "x'".repeat(60_000); // 120 mil caracteres, com aspas para escapar
  const statements = buildStatements('material_requests', { id: 7, items_json: big, notes: null });
  assert.ok(statements.length > 2);
  for (const st of statements) assert.ok(st.length < 100_000, `comando com ${st.length} caracteres`);
  assert.match(statements[0], /VALUES \(7, '', NULL\);$/);
  // Remonta os pedaços como o SQLite faria e confere que o texto volta idêntico
  const rebuilt = statements
    .slice(1)
    .map((st) => st.match(/\|\| '(.*)' WHERE id = 7;$/s)[1].replaceAll("''", "'"))
    .join('');
  assert.equal(rebuilt, big);
});
