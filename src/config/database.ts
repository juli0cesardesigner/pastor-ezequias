/**
 * Acesso ao banco (Cloudflare D1) pelo Worker em /api/sql.
 *
 * O navegador não tem credencial nenhuma: envia o texto da consulta e os valores, e o Worker
 * só executa consultas que estejam em worker/sql-allowlist.json (gerado do código pelo
 * `npm run sql:allowlist`, que roda junto com o build). Consulta nova = rodar o build de novo.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SqlRow = Record<string, any>;

export async function sql(strings: TemplateStringsArray, ...values: unknown[]): Promise<SqlRow[]> {
  // strings.raw é idêntico ao texto do código-fonte, que é o que o gerador da lista extrai
  const query = strings.raw.join('?');
  const params = values.map((v) => (v === undefined ? null : v));

  const res = await fetch('/api/sql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, params }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Falha no banco (${res.status}): ${detail}`);
  }

  const data = (await res.json()) as { rows: SqlRow[] };
  return data.rows;
}
