import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dirname, '../scripts/arch-sync.mjs');

test('arch-sync handles JSONC inline comments, SQL table FKs, extensionless TS imports, auto-init, and --check drift', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arch-sync-test-'));
  try {
    mkdirSync(join(dir, 'migrations'), { recursive: true });
    mkdirSync(join(dir, 'src/sub'), { recursive: true });
    mkdirSync(join(dir, 'openapi'), { recursive: true });

    // JSONC with inline comments, URL inside string, and trailing comma
    writeFileSync(
      join(dir, 'wrangler.jsonc'),
      `{
        "name": "demo-worker", // inline comment
        "vars": { "API_URL": "https://example.com/*keep*/", },
        "d1_databases": [{ "binding": "DB", "database_name": "demo-db" }]
      }`,
    );
    writeFileSync(
      join(dir, 'openapi/openapi.json'),
      JSON.stringify({ paths: { '/v1/ping': { get: { summary: 'Ping | health\ncheck' } } } }),
    );
    writeFileSync(
      join(dir, 'migrations/001.sql'),
      `CREATE TABLE users (id INTEGER PRIMARY KEY);
       CREATE TABLE orders (
         id INTEGER PRIMARY KEY,
         user_id INTEGER,
         FOREIGN KEY (user_id) REFERENCES users(id)
       );`,
    );
    writeFileSync(join(dir, 'src/01-entry.ts'), `import { ok } from './sub';\nimport './helper.js';\nconsole.log(ok);`);
    writeFileSync(join(dir, 'src/sub/index.ts'), `export const ok = true;`);
    writeFileSync(join(dir, 'src/helper.ts'), `export const h = 1;`);

    // 1. Auto-initializes docs/architecture.md
    execFileSync(process.execPath, [SCRIPT, '--root', dir], { encoding: 'utf8' });
    const doc = readFileSync(join(dir, 'docs/architecture.md'), 'utf8');
    assert.match(doc, /Worker: `demo-worker`/);
    assert.match(doc, /Ping \\\| health check/);
    assert.match(doc, /users \|\|--o\{ orders : "user_id"/);
    assert.match(doc, /m_01_entry_ts --> m_sub_index_ts/);
    assert.match(doc, /m_01_entry_ts --> m_helper_ts/);

    // 2. --check passes when up to date
    execFileSync(process.execPath, [SCRIPT, '--root', dir, '--check'], { encoding: 'utf8' });

    // 3. --check fails when code drifts
    writeFileSync(join(dir, 'src/extra.ts'), `export const x = 2;`);
    assert.throws(() => execFileSync(process.execPath, [SCRIPT, '--root', dir, '--check'], { stdio: 'pipe' }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
