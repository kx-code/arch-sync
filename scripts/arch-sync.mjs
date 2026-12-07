/**
 * Zero-dependency, cross-project architecture facts generator & drift checker.
 * Auto-detects Wrangler config, OpenAPI spec, SQL migrations, and TS/JS module graph,
 * then updates the ARCH:AUTO block inside docs/architecture.md.
 *
 * Usage:
 *   node scripts/arch-sync.mjs [--root <dir>]          # sync docs/architecture.md
 *   node scripts/arch-sync.mjs [--root <dir>] --check  # exit 1 if docs/architecture.md is stale
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, posix, relative, resolve } from 'node:path';

function parseArgs(argv) {
  let root = process.cwd();
  let checkOnly = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') checkOnly = true;
    else if (argv[i] === '--root' && argv[i + 1]) root = resolve(argv[++i]);
  }
  return { root, checkOnly };
}

const { root: ROOT, checkOnly } = parseArgs(process.argv.slice(2));
const ARCH_DOC = resolve(ROOT, 'docs/architecture.md');
const START_MARKER = '<!-- ARCH:AUTO:START -->';
const END_MARKER = '<!-- ARCH:AUTO:END -->';
const SOURCE_EXTS = ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.wrangler', '.next', 'coverage']);

/** Strip JSONC // and /* comments plus trailing commas without touching string literals. */
function stripJsonComments(text) {
  const noComments = text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith('"') ? m : ''));
  return noComments.replace(/,(\s*[}\]])/g, '$1');
}

function escapeMdCell(text) {
  return String(text ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

function walkSourceFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSourceFiles(full));
    else if (entry.isFile() && SOURCE_EXTS.some((ext) => entry.name.endsWith(ext)) && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out.sort();
}

function parseWrangler() {
  const candidate = ['wrangler.jsonc', 'wrangler.json'].map((f) => resolve(ROOT, f)).find((p) => existsSync(p));
  if (!candidate) return null;
  const raw = readFileSync(candidate, 'utf8');
  const cfg = JSON.parse(stripJsonComments(raw));
  const bindings = [];
  for (const db of cfg.d1_databases ?? []) bindings.push(`D1: \`${db.binding}\` → \`${db.database_name}\``);
  for (const kv of cfg.kv_namespaces ?? []) bindings.push(`KV: \`${kv.binding}\``);
  for (const r2 of cfg.r2_buckets ?? []) bindings.push(`R2: \`${r2.binding}\` → \`${r2.bucket_name}\``);
  for (const sb of cfg.services ?? []) bindings.push(`Service: \`${sb.binding}\` → \`${sb.service}\``);
  return {
    file: basename(candidate),
    name: cfg.name ?? 'unknown',
    crons: cfg.triggers?.crons ?? [],
    bindings,
    vars: Object.keys(cfg.vars ?? {}),
  };
}

function parseRoutes() {
  const candidate = ['openapi/openapi.json', 'openapi.json', 'docs/openapi.json']
    .map((f) => resolve(ROOT, f))
    .find((p) => existsSync(p));
  if (!candidate) return null;
  const spec = JSON.parse(readFileSync(candidate, 'utf8'));
  const rows = [];
  for (const [path, ops] of Object.entries(spec.paths ?? {})) {
    for (const [method, meta] of Object.entries(ops)) {
      if (['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].includes(method.toLowerCase())) {
        rows.push({ method: method.toUpperCase(), path, summary: escapeMdCell(meta?.summary ?? '') });
      }
    }
  }
  return { file: relative(ROOT, candidate).replace(/\\/g, '/'), rows };
}

function parseMigrations() {
  const migDir = ['migrations', 'supabase/migrations', 'db/migrations']
    .map((d) => resolve(ROOT, d))
    .find((p) => existsSync(p));
  if (!migDir) return null;
  const files = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  if (files.length === 0) return null;
  const tables = [];
  const tableSet = new Set();
  const relations = [];
  const relSeen = new Set();
  const triggers = [];
  const trigSet = new Set();

  const addRel = (from, to, col) => {
    const key = `${from}->${to}:${col}`;
    if (!relSeen.has(key)) {
      relSeen.add(key);
      relations.push({ from, to, col });
    }
  };

  for (const file of files) {
    const sql = readFileSync(resolve(migDir, file), 'utf8');
    const stripped = sql.replace(/--[^\r\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of stripped.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:["`[\w]+\.)?["`\[]?(\w+)["`\]]?\s*\(([\s\S]*?)\)\s*;/gi)) {
      const table = m[1];
      const body = m[2];
      if (!tableSet.has(table)) {
        tableSet.add(table);
        tables.push(table);
      }
      // Column-level REFERENCES (any SQL type: TEXT, INTEGER, UUID, BIGINT, etc.)
      for (const fk of body.matchAll(/(?:^|,)\s*["`\[]?(\w+)["`\]]?\s+[^,\n]+?\bREFERENCES\s+(?:["`[\w]+\.)?["`\[]?(\w+)["`\]]?\s*\(/gi)) {
        if (fk[1].toUpperCase() !== 'FOREIGN') addRel(fk[2], table, fk[1]);
      }
      // Table-level FOREIGN KEY (col) REFERENCES target(id)
      for (const tfk of body.matchAll(/FOREIGN\s+KEY\s*\(\s*["`\[]?(\w+)["`\]]?\s*\)\s*REFERENCES\s+(?:["`[\w]+\.)?["`\[]?(\w+)["`\]]?\s*\(/gi)) {
        addRel(tfk[2], table, tfk[1]);
      }
    }
    for (const t of stripped.matchAll(/CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?(\w+)["`\]]?/gi)) {
      if (!trigSet.has(t[1])) {
        trigSet.add(t[1]);
        triggers.push(t[1]);
      }
    }
  }
  return { dir: relative(ROOT, migDir).replace(/\\/g, '/'), tables, relations, triggers };
}

function resolveImportTarget(fromRel, spec, nodeSet) {
  const base = posix.normalize(posix.join(dirname(fromRel), spec));
  if (nodeSet.has(base)) return base;
  // Support TS ESM convention: ./foo.js -> ./foo.ts / ./foo.tsx
  if (base.endsWith('.js') || base.endsWith('.mjs')) {
    const stem = base.replace(/\.(m?js)$/, '');
    for (const ext of ['.ts', '.tsx', '.mts']) {
      if (nodeSet.has(`${stem}${ext}`)) return `${stem}${ext}`;
    }
  }
  // Extensionless import: ./foo -> ./foo.ts, ./foo/index.ts
  for (const ext of SOURCE_EXTS) {
    if (nodeSet.has(`${base}${ext}`)) return `${base}${ext}`;
  }
  for (const ext of SOURCE_EXTS) {
    if (nodeSet.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
  }
  return null;
}

function parseModuleGraph() {
  const srcDir = resolve(ROOT, 'src');
  const files = walkSourceFiles(srcDir);
  if (files.length === 0) return null;
  const rel = (f) => relative(srcDir, f).replace(/\\/g, '/');
  const idMap = new Map();
  const usedIds = new Set();
  const nodeId = (r) => {
    if (idMap.has(r)) return idMap.get(r);
    let id = `m_${r.replace(/[^a-zA-Z0-9]/g, '_')}`;
    let n = 2;
    while (usedIds.has(id)) id = `m_${r.replace(/[^a-zA-Z0-9]/g, '_')}_${n++}`;
    usedIds.add(id);
    idMap.set(r, id);
    return id;
  };
  const nodes = files.map((f) => rel(f));
  const nodeSet = new Set(nodes);
  const edges = [];
  const seen = new Set();

  for (const file of files) {
    const from = rel(file);
    const code = readFileSync(file, 'utf8');
    // Match import/export ... from './x' and bare side-effect import './x'
    for (const m of code.matchAll(/(?:from|import)\s+['"](\.[^'"]+)['"]/g)) {
      const resolved = resolveImportTarget(from, m[1], nodeSet);
      const key = `${from}->${resolved}`;
      if (resolved && !seen.has(key)) {
        seen.add(key);
        edges.push([from, resolved]);
      }
    }
  }
  return { nodes, edges, nodeId };
}

function renderAutoBlock() {
  const wrangler = parseWrangler();
  const routes = parseRoutes();
  const db = parseMigrations();
  const graph = parseModuleGraph();

  const lines = [
    START_MARKER,
    '## 自动生成结构清单（由 `npm run arch:sync` 生成，请勿手工编辑）',
  ];

  if (wrangler) {
    lines.push(
      '',
      `### Cloudflare 运行时绑定（来源：\`${wrangler.file}\`）`,
      '',
      `- Worker: \`${wrangler.name}\``,
      `- Crons: ${wrangler.crons.length ? wrangler.crons.map((c) => `\`${c}\``).join(', ') : '无'}`,
      `- Bindings: ${wrangler.bindings.length ? wrangler.bindings.join(' / ') : '无'}`,
      `- Plain Vars: ${wrangler.vars.length ? wrangler.vars.map((v) => `\`${v}\``).join(', ') : '无'}`,
    );
  }

  if (routes && routes.rows.length > 0) {
    lines.push(
      '',
      `### HTTP 接口清单（来源：\`${routes.file}\`）`,
      '',
      '| Method | Path | Summary |',
      '| --- | --- | --- |',
      ...routes.rows.map((r) => `| \`${r.method}\` | \`${r.path}\` | ${r.summary} |`),
    );
  }

  if (db) {
    lines.push(
      '',
      `### 数据库表与外键关系（来源：\`${db.dir}/*.sql\`）`,
      '',
      `- Tables (${db.tables.length}): ${db.tables.map((t) => `\`${t}\``).join(', ')}`,
      `- Triggers (${db.triggers.length}): ${db.triggers.length ? db.triggers.map((t) => `\`${t}\``).join(', ') : '无'}`,
    );
    if (db.relations.length > 0) {
      lines.push(
        '',
        '```mermaid',
        'erDiagram',
        ...db.relations.map((r) => `    ${r.from} ||--o{ ${r.to} : "${r.col}"`),
        '```',
      );
    }
  }

  if (graph) {
    lines.push(
      '',
      '### 源码模块依赖图（来源：`src/`）',
      '',
      '```mermaid',
      'flowchart LR',
      ...graph.nodes.map((n) => `    ${graph.nodeId(n)}["${n}"]`),
      ...graph.edges.map(([a, b]) => `    ${graph.nodeId(a)} --> ${graph.nodeId(b)}`),
      '```',
    );
  }

  lines.push(END_MARKER);
  return lines.join('\n');
}

const generated = renderAutoBlock();

if (!existsSync(ARCH_DOC)) {
  if (checkOnly) {
    console.error('docs/architecture.md does not exist. Run: npm run arch:sync');
    process.exit(1);
  }
  mkdirSync(dirname(ARCH_DOC), { recursive: true });
  const skeleton = [
    `# ${basename(ROOT)} 项目架构`,
    '',
    '## 高层系统拓扑（架构变更时由 Agent / 人工维护）',
    '',
    '```mermaid',
    'flowchart LR',
    '    Client["调用方"] --> App["核心服务"]',
    '```',
    '',
    generated,
    '',
  ].join('\n');
  writeFileSync(ARCH_DOC, skeleton, 'utf8');
  console.log('Initialized docs/architecture.md');
  process.exit(0);
}

const current = readFileSync(ARCH_DOC, 'utf8');
const startIdx = current.indexOf(START_MARKER);
const endIdx = current.indexOf(END_MARKER);
if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
  console.error('docs/architecture.md is missing ARCH:AUTO markers');
  process.exit(1);
}

const updated = `${current.slice(0, startIdx)}${generated}${current.slice(endIdx + END_MARKER.length)}`;

if (checkOnly) {
  if (current.replace(/\r\n/g, '\n') !== updated.replace(/\r\n/g, '\n')) {
    console.error('docs/architecture.md is out of date. Run: npm run arch:sync');
    process.exit(1);
  }
  console.log('docs/architecture.md is up to date');
} else {
  writeFileSync(ARCH_DOC, updated, 'utf8');
  console.log('Synced docs/architecture.md');
}
