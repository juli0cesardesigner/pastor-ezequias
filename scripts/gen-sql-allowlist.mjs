// Gera worker/sql-allowlist.json: o texto exato de cada consulta sql`...` usada no app.
// O Worker só executa consultas que estejam nesta lista, então o navegador não consegue rodar SQL arbitrário.
// Cada ${...} vira '?', igual ao que src/config/database.ts envia (strings.raw.join('?')).
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const srcDir = join(root, 'src');
const outFile = join(root, 'worker', 'sql-allowlist.json');

function listFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return listFiles(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

/** Extrai os templates sql`...` de um arquivo, trocando cada ${expr} (chaves balanceadas) por '?' */
export function extractSqlTemplates(source) {
  const templates = [];
  const re = /\bsql`/g;
  let m;
  while ((m = re.exec(source))) {
    let i = m.index + m[0].length;
    let text = '';
    for (;;) {
      if (i >= source.length) throw new Error('Template sql` sem fechamento');
      const ch = source[i];
      if (ch === '`') break;
      if (ch === '\\') {
        text += ch + source[i + 1];
        i += 2;
        continue;
      }
      if (ch === '$' && source[i + 1] === '{') {
        let depth = 1;
        i += 2;
        while (depth > 0) {
          if (i >= source.length) throw new Error('Interpolação ${ sem fechamento');
          if (source[i] === '{') depth++;
          else if (source[i] === '}') depth--;
          else if (source[i] === '`') throw new Error('Template aninhado dentro de sql`...` não é suportado');
          i++;
        }
        text += '?';
        continue;
      }
      text += ch;
      i++;
    }
    templates.push({ text, index: m.index });
    re.lastIndex = i + 1;
  }
  return templates;
}

/** true se algum '?' cair dentro de um literal '...' do SQL ('' é aspa escapada) */
export function hasPlaceholderInsideQuotes(text) {
  let inQuote = false;
  for (const ch of text) {
    if (ch === "'") inQuote = !inQuote; // '' alterna duas vezes: continua dentro
    else if (ch === '?' && inQuote) return true;
  }
  return false;
}

const FORBIDDEN =/\b(CREATE|ALTER|DROP|ATTACH|PRAGMA|VACUUM)\b/i;

function main() {
  const queries = new Set();
  const problems = [];
  for (const file of listFiles(srcDir)) {
    const source = readFileSync(file, 'utf8');
    for (const { text, index } of extractSqlTemplates(source)) {
      const where = `${relative(root, file)}:${source.slice(0, index).split('\n').length}`;
      // Schema muda só por migração (migrations/*.sql), nunca pelo navegador
      if (FORBIDDEN.test(text)) problems.push(`${where}: DDL/comando administrativo não permitido em sql\`\``);
      // '?' dentro de aspas não é parâmetro: indicaria interpolação dentro de string SQL
      if (hasPlaceholderInsideQuotes(text)) problems.push(`${where}: interpolação dentro de aspas`);
      queries.add(text);
    }
  }
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  const list = [...queries].sort();
  writeFileSync(outFile, JSON.stringify(list, null, 2) + '\n');
  console.log(`sql-allowlist: ${list.length} consultas`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
