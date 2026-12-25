#!/usr/bin/env node

/**
 * SDD-GL Model Context Protocol (MCP) Server
 * Exposes Spec-Driven Development tools via standard JSON-RPC stdio protocol.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { execFileSync } = require('child_process');
const { runCommand, timeoutFrom } = require('./run-command.js');

const PROJECT_ROOT = process.env.SDD_PROJECT_ROOT || process.cwd();
const PACKAGE_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version || '0.0.0';
  } catch (error) {
    return '0.0.0';
  }
})();
const CONTRACTS_DIR = path.join(PROJECT_ROOT, 'contracts');
const SDD_DIR = path.join(PROJECT_ROOT, '.sdd');
const SDD_RUNS_DIR = path.join(SDD_DIR, 'runs');
const STATE_DIR = path.join(SDD_DIR, 'state');
const METRICS_FILE = path.join(SDD_DIR, 'metrics.json');
const USAGE_FILE = path.join(SDD_DIR, 'usage.json');

// Telemetry can be disabled with SDD_TELEMETRY=off (used by read-only CLI commands).
const TELEMETRY_ENABLED = process.env.SDD_TELEMETRY !== 'off';

// Read-only tools must NEVER create files in the project (FEAT-0029 BR-004 / AC-005).
// Only the write paths call this.
function ensureWritableDirs() {
  if (!fs.existsSync(CONTRACTS_DIR)) fs.mkdirSync(CONTRACTS_DIR, { recursive: true });
  if (!fs.existsSync(SDD_RUNS_DIR)) fs.mkdirSync(SDD_RUNS_DIR, { recursive: true });
  if (!fs.existsSync(SDD_DIR)) fs.mkdirSync(SDD_DIR, { recursive: true });
}

function stateDirExists() {
  return fs.existsSync(SDD_DIR);
}

// Contract IDs found in a text, left to right (FIX-0016 BR-001 / BR-003): FEAT or
// FIX, any number of areas and a number. `FIX-0001`, `FIX-UI-999`, `FEAT-UI-MOBILE-001`.
// Every reader of IDs goes through here, in the CLI and in the MCP server.
function findContractIds(text) {
  const pattern = /(?<![A-Za-z])(FEAT|FIX)-((?:[A-Z][A-Z0-9]*-)*)(\d+)(?!\d)/g;
  return [...String(text || '').matchAll(pattern)].map(match => ({
    id: match[0],
    type: match[1],
    area: match[2].replace(/-$/, ''),
    number: parseInt(match[3], 10)
  }));
}

const AREA_PATTERN = /^[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*$/;

// Pure helper: computes the next correlational contract ID from a list of file names.
// Numbers >= 9000 are excluded (reserved range for validation/sandbox contracts,
// e.g. FEAT-9999). Next ID = max(correlational numbers) + 1, or the first ID when
// none exist (BR-001). Each type and area has its own sequence (FEAT-0039 BR-001).
// `names` mixes file names (any position: `02-FIX-0002-slug.md`) and header IDs.
// IDs >= 9000 are reserved for examples and never count (FIX-0009 BR-002).
function computeNextContractId(names, type, area = '') {
  const numbers = names
    .flatMap(name => findContractIds(name))
    .filter(found => found.type === type && found.area === area && found.number < 9000)
    .map(found => found.number);
  const next = (numbers.length > 0 ? Math.max(...numbers) : 0) + 1;
  return area
    ? `${type}-${area}-${String(next).padStart(3, '0')}`
    : `${type}-${String(next).padStart(4, '0')}`;
}

// Every ID already in use under contracts/ (subfolders included, so discarded
// contracts are never reissued): file names plus `# ID:` headers (FIX-0009 BR-001).
function collectUsedContractIds(dir) {
  const names = [];
  const walk = current => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (error) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.toLowerCase().endsWith('.md')) {
        names.push(entry.name);
        const head = fs.readFileSync(full, 'utf8').slice(0, 600);
        const id = head.match(/^#\s*ID:\s*(\S+)/m);
        if (id) names.push(id[1]);
      }
    }
  };
  walk(dir);
  return names;
}

// ---------------------------------------------------------------------------
// Loop step verification (FEAT-0015)
// The step outcome is never fabricated: it is either reported by the agent that
// actually ran the work (FEAT-0007 Main Flow step 3) or produced by executing
// the layer's verification command and reading its real exit code (BR-003).
// ---------------------------------------------------------------------------

const RESULT_VALUES = ['PASS', 'FAIL', 'BLOCKED', 'NOT_WRITABLE'];
const RESULT_TO_STATUS = { PASS: '✅', FAIL: '❌', BLOCKED: '❌', NOT_WRITABLE: '❌' };

function normalizeReportedResult(value) {
  if (value === undefined || value === null || value === '') return null;
  const normalized = String(value).trim().toUpperCase();
  if (RESULT_VALUES.includes(normalized)) return normalized;
  return { invalid: String(value) };
}

// FEAT-0040 BR-002: environment, then `commands` in .sdd/config.json, then the project's
// own test script. There is no default for the other layers: nothing is assumed.
function resolveLayerCommand(layer) {
  const fromEnv = process.env[`SDD_LOOP_CMD_${String(layer).toUpperCase()}`];
  if (fromEnv) return fromEnv;
  const commands = readProjectConfig(PROJECT_ROOT).commands;
  const configured = commands && commands[layer];
  if (typeof configured === 'string' && configured.trim()) return configured.trim();
  if (layer !== 'functional') return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
    return manifest.scripts && manifest.scripts.test ? 'npm test' : null;
  } catch (error) {
    return null;
  }
}

function tailOutput(value, limit = 1500) {
  const text = String(value || '').trim();
  return text.length > limit ? `...${text.slice(-limit)}` : text;
}

// ---------------------------------------------------------------------------
// Quality metrics ledger (FEAT-0016)
// `.sdd/metrics.json` is the single source of truth for quality metrics (BR-001):
// FPQR, average retries, per-layer success rates and ambiguity escalation rate.
// ---------------------------------------------------------------------------

const METRICS_SCHEMA_VERSION = 1;
const DEFAULT_LAYERS = ['functional', 'static', 'security', 'arch'];
const CONFIG_FILE = path.join(SDD_DIR, 'config.json');

// Verification layers are configurable per project (`.sdd/config.json`).
// The default keeps the four standard layers.
function getLayerNames() {
  try {
    const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (Array.isArray(config.layers) && config.layers.length > 0) {
      return config.layers.map(String);
    }
  } catch (error) {
    // No config (or unreadable): fall back to the defaults.
  }
  return DEFAULT_LAYERS;
}

const LAYERS = getLayerNames();

function defaultMetrics() {
  const layerSuccessRates = {};
  const perLayer = {};
  for (const layer of LAYERS) {
    layerSuccessRates[layer] = 0;
    perLayer[layer] = { steps: 0, pass: 0, fail: 0 };
  }

  return {
    schema_version: METRICS_SCHEMA_VERSION,
    last_updated: null,
    first_pass_quality_rate: null,
    average_retries: 0,
    layer_success_rates: layerSuccessRates,
    ambiguity_escalation_rate: 0,
    counters: {
      steps_total: 0,
      steps_pass: 0,
      steps_fail: 0,
      steps_blocked: 0,
      verified_steps: 0,
      verified_pass: 0,
      retries_total: 0,
      ambiguities_escalated: 0,
      contracts_resolved: 0
    },
    per_layer: perLayer
  };
}

function mergeMetrics(parsed) {
  const base = defaultMetrics();
  const merged = {
    ...base,
    ...parsed,
    layer_success_rates: { ...base.layer_success_rates, ...(parsed.layer_success_rates || {}) },
    counters: { ...base.counters, ...(parsed.counters || {}) },
    per_layer: { ...base.per_layer, ...(parsed.per_layer || {}) }
  };
  // FEAT-0041 BR-003: a rate built only from declared steps says nothing about quality.
  if (!merged.counters.verified_steps) merged.first_pass_quality_rate = null;
  return merged;
}

// Reads the ledger. Only counter/rate data is stored: no PII, no secrets (BR-004).
function readMetrics() {
  if (!fs.existsSync(METRICS_FILE)) {
    return { metrics: defaultMetrics(), source: 'defaults', warning: null };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(METRICS_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || parsed.schema_version !== METRICS_SCHEMA_VERSION) {
      return {
        metrics: defaultMetrics(),
        source: 'defaults',
        warning: 'metrics.json has an unexpected schema; falling back to defaults.'
      };
    }
    return { metrics: mergeMetrics(parsed), source: 'file', warning: null };
  } catch (e) {
    return {
      metrics: defaultMetrics(),
      source: 'defaults',
      warning: `metrics.json is unreadable (${e.message}); falling back to defaults.`
    };
  }
}

function recomputeDerivedMetrics(metrics) {
  const ratio = (num, den) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);
  const counters = metrics.counters;

  metrics.first_pass_quality_rate = counters.verified_steps > 0 ? ratio(counters.verified_pass, counters.verified_steps) : null;
  metrics.average_retries = counters.contracts_resolved > 0
    ? Math.round((counters.retries_total / counters.contracts_resolved) * 100) / 100
    : 0;
  metrics.ambiguity_escalation_rate = ratio(counters.ambiguities_escalated, counters.steps_total);

  for (const layer of LAYERS) {
    const bucket = metrics.per_layer[layer] || { steps: 0, pass: 0, fail: 0 };
    metrics.layer_success_rates[layer] = ratio(bucket.pass, bucket.steps);
  }

  metrics.last_updated = new Date().toISOString();
  return metrics;
}

// BR-003: atomic write (temp file + rename) so a crash never leaves a half file.
function writeMetricsAtomic(metrics) {
  const dir = path.dirname(METRICS_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${METRICS_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, METRICS_FILE);
}

function recordStepOutcome(layer, itemStatus, contractJustResolved, origin) {
  const { metrics } = readMetrics();
  const bucket = metrics.per_layer[layer] || { steps: 0, pass: 0, fail: 0 };

  metrics.counters.steps_total += 1;
  bucket.steps += 1;
  if (origin === 'verified') {
    metrics.counters.verified_steps += 1;
    if (itemStatus === 'PASS') metrics.counters.verified_pass += 1;
  }

  if (itemStatus === 'PASS') {
    metrics.counters.steps_pass += 1;
    bucket.pass += 1;
  } else if (itemStatus === 'FAIL') {
    metrics.counters.steps_fail += 1;
    bucket.fail += 1;
  } else {
    metrics.counters.steps_blocked += 1;
  }

  metrics.per_layer[layer] = bucket;
  if (contractJustResolved) metrics.counters.contracts_resolved += 1;

  writeMetricsAtomic(recomputeDerivedMetrics(metrics));
}

function isContractFullyComplete(text) {
  const match = text.match(/## Completion Map\n([\s\S]*?)(?:\n## |\n*$)/);
  if (!match) return false;
  const lines = match[1].split('\n').map(l => l.trim()).filter(l => l.startsWith('# ') && l.includes('|'));
  if (lines.length < 2) return false;
  const items = lines.slice(1);
  return items.length > 0 && items.every(line => line.endsWith('✅'));
}

// ---------------------------------------------------------------------------
// Contract parsing helpers (FEAT-0007: the server is a deterministic ledger)
//
// The format is neutral: sections can be written in English or Spanish and the
// contract type comes from front-matter, the ID or the file name — never from a
// single hardcoded convention (see the FIX with a `## Pasos` heading).
// ---------------------------------------------------------------------------

const SECTION_KEYS = {
  userStory: ['User Story', 'Historia de Usuario'],
  intent: ['Intent', 'Intencion', 'Intención'],
  useCase: ['Use Case', 'Caso de Uso'],
  flow: [
    'Main Flow',
    'Flujo Principal',
    'Reproduction Steps',
    'Pasos de Reproduccion',
    'Pasos de Reproducción',
    'Pasos'
  ],
  alternativeFlows: ['Alternative Flows', 'Flujos Alternativos', 'Flujos alternativos'],
  businessRules: ['Business Rules', 'Reglas de Negocio', 'Reglas de negocio'],
  acceptanceCriteria: ['Acceptance Criteria', 'Criterios de Aceptacion', 'Criterios de Aceptación'],
  entities: ['Entities Affected', 'Entidades Afectadas', 'Entidades afectadas'],
  inferredAssumptions: ['Inferred Assumptions', 'Supuestos Inferidos', 'Supuestos inferidos'],
  ambiguityLog: ['Ambiguity Log', 'Registro de Ambiguedades', 'Registro de Ambigüedades'],
  completionMap: ['Completion Map', 'Mapa de Completitud'],
  definitionOfDone: ['Definition of Done', 'Definicion de Terminado', 'Definición de Terminado']
};

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Accepts a section key (aliases resolved) or a literal heading.
function extractSection(text, keyOrHeading) {
  const candidates = SECTION_KEYS[keyOrHeading] || [keyOrHeading];
  for (const heading of candidates) {
    const pattern = new RegExp(`##\\s+${escapeRegExp(heading)}\\s*\\n([\\s\\S]*?)(?=\\n##\\s|$)`, 'i');
    const match = text.match(pattern);
    if (match) return match[1];
  }
  return '';
}

// Counts numbered steps written either as a list (`1. …`) or as a heading
// (`### 1. …`), both common in real contracts.
function countNumberedSteps(section) {
  return (section.match(/^\s*(?:#{2,4}\s*)?\d+\.\s+\S/gm) || []).length;
}

function collectIds(text, prefix) {
  const matches = text.match(new RegExp(`\\b${prefix}-\\d+\\b`, 'g')) || [];
  return [...new Set(matches)];
}

function collectSectionIds(text, sectionKey, prefix) {
  const section = extractSection(text, sectionKey);
  return collectIds(section, prefix);
}

// Parses an optional YAML front-matter block (`--- key: value ---`).
function parseFrontMatter(text) {
  const match = (text || '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};

  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (pair) meta[pair[1].toLowerCase()] = pair[2].trim();
  }
  return meta;
}

// Type resolution order: front-matter -> ID/file prefix. Null when neither says it.
function declaredContractType(contractId, text, fileName) {
  const meta = parseFrontMatter(text);
  if (meta.type) return String(meta.type).toLowerCase();

  const [first] = findContractIds(`${contractId || ''} ${fileName || ''}`.toUpperCase());
  if (!first) return null;
  return first.type === 'FIX' ? 'fix' : 'feature';
}

function inferContractType(contractId, text, fileName) {
  return declaredContractType(contractId, text, fileName) || 'feature';
}

// A contract is recognized by its header, not by its extension: `contracts/` may
// also hold a README or free-form notes that must be ignored.
function isContractText(text) {
  return /^#\s*ID:/m.test(text) && /^#\s*Status:/m.test(text);
}

// Contracts are parsed as LF and written back with the line ending the file
// already had, so a CRLF contract (Windows editor, core.autocrlf) stays CRLF and
// every regex in the core can assume `\n` (FIX-0003).
function readContractText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function contractEol(file) {
  try {
    return fs.readFileSync(file, 'utf8').includes('\r\n') ? '\r\n' : '\n';
  } catch (error) {
    return '\n';
  }
}

function writeContractText(file, text, eol = contractEol(file)) {
  const lf = String(text).replace(/\r\n/g, '\n');
  fs.writeFileSync(file, eol === '\r\n' ? lf.replace(/\n/g, '\r\n') : lf, 'utf8');
}

// Status and Mode come only from their header lines, never from the body: a
// contract whose prose mentions "Status: APPROVED" is still a draft (FIX-0008).
function readHeaderField(text, field) {
  const match = String(text || '').match(new RegExp(`^#\\s*${field}:\\s*(\\S+)\\s*$`, 'm'));
  return match ? match[1].toUpperCase() : null;
}

function isLoopEnabled(text) {
  return readHeaderField(text, 'Status') === 'APPROVED' && readHeaderField(text, 'Mode') === 'LOOP';
}

// Spec fingerprint recorded by `sdd approve` and checked by the Loop (FIX-0004).
// It covers the spec only: the Status/Mode/Approved-* header lines and the two
// sections the Loop itself writes (Ambiguity Log, Completion Map) are excluded,
// so running the Loop never changes it, and CRLF/LF give the same value.
const APPROVAL_HASH_FORMAT = '2';
const APPROVAL_HEADER = /^#\s*(Status|Mode|Approved-By|Approved-At|Approved-Hash|Approved-Hash-Format):/;

function computeSpecFingerprint(text) {
  const kept = [];
  let skipping = false;
  for (const line of String(text).replace(/\r\n/g, '\n').split('\n')) {
    if (/^##\s/.test(line)) {
      skipping = /^##\s+(Ambiguity Log|Registro de Ambig[uü]edades|Completion Map|Mapa de Completitud)\s*$/i.test(line);
    }
    if (skipping || APPROVAL_HEADER.test(line)) continue;
    kept.push(line);
  }
  return crypto.createHash('sha256').update(kept.join('\n').trim()).digest('hex').slice(0, 12);
}

function approvalDrift(text) {
  const format = (String(text).match(/^#\s*Approved-Hash-Format:\s*(\S+)\s*$/m) || [])[1];
  const approved = (String(text).match(/^#\s*Approved-Hash:\s*([0-9a-f]+)\s*$/m) || [])[1];
  if (format !== APPROVAL_HASH_FORMAT || !approved) return { checked: false, drifted: false };
  const current = computeSpecFingerprint(text);
  return { checked: true, drifted: current !== approved, approved, current };
}

// Files that *look* like contracts but cannot be read as one are real errors.
function looksLikeContract(text) {
  return /^#\s*CONTRACT:/m.test(text);
}

function listContractFiles() {
  if (!fs.existsSync(CONTRACTS_DIR)) return [];
  return fs
    .readdirSync(CONTRACTS_DIR, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
    .map(entry => entry.name)
    .filter(name => {
      try {
        return isContractText(fs.readFileSync(path.join(CONTRACTS_DIR, name), 'utf8'));
      } catch (error) {
        return false;
      }
    });
}

// Finds a contract by ID regardless of the file naming convention
// (`FIX-0001.md`, `02-FIX-0002-sdd-gl-ci-verde.md`, etc.).
function resolveContractFile(contractId) {
  if (!contractId) return null;

  const files = listContractFiles();
  const exact = `${contractId}.md`;
  if (files.includes(exact)) return path.join(CONTRACTS_DIR, exact);

  const byName = files.find(name => name.endsWith(`-${contractId}.md`) || name.startsWith(`${contractId}-`));
  if (byName) return path.join(CONTRACTS_DIR, byName);

  const idPattern = new RegExp(`^#\\s*ID:\\s*${escapeRegExp(contractId)}\\s*$`, 'm');
  for (const name of files) {
    const fullPath = path.join(CONTRACTS_DIR, name);
    const head = fs.readFileSync(fullPath, 'utf8').slice(0, 600);
    if (idPattern.test(head)) return fullPath;
  }

  return null;
}

function extractCriterionText(text, itemId) {
  const pattern = new RegExp(`^\\s*(?:-|\\d+\\.)\\s*${escapeRegExp(itemId)}:?\\s*(.*)$`, 'm');
  const match = text.match(pattern);
  return match ? `${itemId}: ${match[1].trim()}` : null;
}

// Builds the Completion Map from the inference table in protocol/contract.md.
function buildCompletionMap(text, contractId) {
  const lines = ['# [item-id]|[layer]|[test-id]|[agente]|[status]'];

  const flowSteps = countNumberedSteps(extractSection(text, 'flow'));
  if (flowSteps > 0) {
    const testIdByLayer = {
      functional: `functional-tests:${contractId}-main`,
      static: `static-analysis:${contractId}-main`,
      security: `security-scan:${contractId}-main`,
      arch: `arch-guard:${contractId}-main`
    };
    for (const layer of LAYERS) {
      lines.push(`# Main Flow | ${layer} | ${testIdByLayer[layer]} | ${layer === 'functional' ? 'tester' : 'verifier'} | ❌`);
    }
  }

  for (const af of collectSectionIds(text, 'alternativeFlows', 'AF')) {
    lines.push(`# ${af} | functional | unit-test:${contractId}-${af.toLowerCase().replace('-', '')} | tester | ❌`);
  }
  for (const br of collectSectionIds(text, 'businessRules', 'BR')) {
    lines.push(`# ${br} | functional | unit-test:${contractId}-${br.toLowerCase().replace('-', '')} | tester | ❌`);
  }
  for (const ac of collectSectionIds(text, 'acceptanceCriteria', 'AC')) {
    lines.push(`# ${ac} | functional | assertion:${contractId}-${ac.toLowerCase().replace('-', '')} | tester | ❌`);
  }

  return lines.length > 1 ? lines.join('\n') : null;
}

// ---------------------------------------------------------------------------
// Per-criterion state (reconciliation when the spec changes)
//
// Every criterion keeps a hash of its normalized text. When the contract is
// edited after approval, only the items whose own criterion changed are reset;
// the rest keep their verified state.
// ---------------------------------------------------------------------------

function contractStatePath(contractId) {
  const safe = String(contractId).replace(/[^\w.-]/g, '_');
  return path.join(STATE_DIR, `${safe}.json`);
}

function readContractState(contractId) {
  const file = contractStatePath(contractId);
  if (!fs.existsSync(file)) return { schema_version: 1, contract: contractId, criteria: {} };

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      schema_version: 1,
      contract: contractId,
      criteria: parsed && typeof parsed.criteria === 'object' ? parsed.criteria : {}
    };
  } catch (error) {
    return { schema_version: 1, contract: contractId, criteria: {} };
  }
}

function writeContractState(contractId, criteria) {
  if (!fs.existsSync(STATE_DIR)) fs.mkdirSync(STATE_DIR, { recursive: true });

  const file = contractStatePath(contractId);
  const payload = {
    schema_version: 1,
    contract: contractId,
    updated_at: new Date().toISOString(),
    criteria
  };
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

// Whitespace-normalized hash: re-indenting does not invalidate, rewording does.
function hashCriterion(value) {
  return crypto
    .createHash('sha256')
    .update(String(value).replace(/\s+/g, ' ').trim())
    .digest('hex')
    .slice(0, 16);
}

function computeCriteriaHashes(text) {
  const hashes = {};

  const flow = extractSection(text, 'flow');
  if (countNumberedSteps(flow) > 0) hashes['Main Flow'] = hashCriterion(flow);

  const sections = [
    ['alternativeFlows', 'AF'],
    ['businessRules', 'BR'],
    ['acceptanceCriteria', 'AC']
  ];

  for (const [key, prefix] of sections) {
    for (const line of extractSection(text, key).split('\n')) {
      const match = line.match(new RegExp(`^\\s*-\\s*(${prefix}-\\d+):\\s*(.*)$`));
      if (match) hashes[match[1]] = hashCriterion(match[2]);
    }
  }

  return hashes;
}

function parseCompletionMap(text) {
  const match = text.match(/##\s*Completion Map\n([\s\S]*?)(?=\n##\s|(?![\s\S]))/);
  if (!match) return null;

  const lines = match[1].split('\n');
  const header = lines.find(line => line.includes('[item-id]')) || '# [item-id]|[layer]|[test-id]|[agente]|[status]';
  const rows = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('# ') || !trimmed.includes('|') || trimmed.includes('[item-id]')) continue;

    const parts = trimmed.split('|').map(part => part.trim());
    const hasLayerColumn = parts.length >= 5;
    rows.push({
      raw: line,
      name: parts[0].replace(/^#\s*/, ''),
      layer: hasLayerColumn ? parts[1] : 'functional',
      testId: hasLayerColumn ? parts[2] : parts[1],
      agent: hasLayerColumn ? parts[3] : parts[2],
      status: parts[parts.length - 1],
      hasLayerColumn
    });
  }

  return { match, header, rows };
}

function mapRow(name, layer, testId, agent) {
  return `# ${name} | ${layer} | ${testId} | ${agent} | ❌`;
}

function buildRowsForCriterion(name, contractId) {
  if (name === 'Main Flow') {
    return [
      mapRow('Main Flow', 'functional', `functional-tests:${contractId}-main`, 'tester'),
      mapRow('Main Flow', 'static', `static-analysis:${contractId}-main`, 'verifier'),
      mapRow('Main Flow', 'security', `security-scan:${contractId}-main`, 'verifier'),
      mapRow('Main Flow', 'arch', `arch-guard:${contractId}-main`, 'verifier')
    ];
  }

  const slug = name.toLowerCase().replace('-', '');
  const prefix = name.startsWith('AF') ? 'unit-test' : name.startsWith('BR') ? 'unit-test' : 'assertion';
  return [mapRow(name, 'functional', `${prefix}:${contractId}-${slug}`, 'tester')];
}

/**
 * Reconciles the Completion Map with the current contract text.
 * Returns the changes applied and whether the file was rewritten.
 */
function reconcileContract(contractId) {
  const filepath = resolveContractFile(contractId);
  if (!filepath) return { error: `Contract ${contractId} not found.` };

  const text = readContractText(filepath);
  const map = parseCompletionMap(text);
  const current = computeCriteriaHashes(text);

  // Without criteria in the spec there is nothing to reconcile against: leave the
  // map untouched instead of deleting every row.
  if (Object.keys(current).length === 0) {
    return { contract_id: contractId, changed: false, changes: [], reason: 'no-criteria' };
  }

  if (!map || map.rows.length === 0) {
    writeContractState(contractId, current);
    return { contract_id: contractId, changes: [], rebuilt: false, reason: 'no-completion-map' };
  }

  const stored = readContractState(contractId).criteria;
  const changes = [];
  const updatedRows = [];
  const present = new Set();

  for (const row of map.rows) {
    present.add(row.name);

    if (!(row.name in current)) {
      changes.push({ item: row.name, layer: row.layer, change: 'removed' });
      continue;
    }

    const isStale = stored[row.name] !== undefined && stored[row.name] !== current[row.name];
    updatedRows.push({
      ...row,
      status: isStale ? '❌' : row.status
    });

    if (isStale && row.name !== 'Main Flow') {
      changes.push({ item: row.name, layer: row.layer, change: 'modified' });
    } else if (isStale && row.name === 'Main Flow' && row.layer === 'functional') {
      changes.push({ item: row.name, layer: row.layer, change: 'modified' });
    }
  }

  const additions = [];
  for (const name of Object.keys(current)) {
    if (present.has(name)) continue;
    additions.push({ item: name, change: 'added' });
    additions[additions.length - 1].rows = buildRowsForCriterion(name, contractId);
  }

  const mapChanged = changes.length > 0 || additions.length > 0;

  if (mapChanged) {
    const lines = [
      map.header,
      ...updatedRows.map(row => row.raw.replace(/\|\s*(?:✅|⏳|❌)\s*$/, `| ${row.status}`)),
      ...additions.flatMap(addition => addition.rows)
    ];
    const rebuilt = `## Completion Map\n${lines.join('\n')}`;
    writeContractText(filepath, text.replace(map.match[0], rebuilt));
    changes.push(...additions.map(addition => ({ item: addition.item, change: addition.change })));
  }

  writeContractState(contractId, current);

  return {
    contract_id: contractId,
    changed: mapChanged,
    changes,
    modified: changes.filter(change => change.change === 'modified').length,
    added: changes.filter(change => change.change === 'added').length,
    removed: changes.filter(change => change.change === 'removed').length
  };
}

// Heuristic BR <-> AC contradiction detection (BR-003).
function detectContradictions(text) {
  // Mirrors "field <op> number" on both sides; only the identifier adjacent to the
  // operator counts, so prose like "acepta monto = 0" still yields the field "monto".
  const constraint = /([A-Za-z_][\w.]*)\s*(>=|<=|>|<|=)\s*(-?\d+(?:\.\d+)?)/;
  const brs = [...text.matchAll(/^\s*-\s*(BR-\d+):?\s*(.*)$/gm)].map(m => ({ id: m[1], body: m[2] }));
  const acs = [...text.matchAll(/^\s*-\s*(AC-\d+):?\s*(.*)$/gm)].map(m => ({ id: m[1], body: m[2] }));
  const contradictions = [];

  for (const br of brs) {
    const rule = br.body.match(constraint);
    if (!rule) continue;
    const field = rule[1].trim().toLowerCase();
    const operator = rule[2];
    const value = Number(rule[3]);

    for (const ac of acs) {
      const assertion = ac.body.match(constraint);
      if (!assertion) continue;
      if (assertion[1].trim().toLowerCase() !== field) continue;

      const acOperator = assertion[2];
      const acValue = Number(assertion[3]);
      if (acOperator !== '=') continue;

      const satisfied = operator === '>' ? acValue > value
        : operator === '>=' ? acValue >= value
          : operator === '<' ? acValue < value
            : operator === '<=' ? acValue <= value
              : acValue === value;

      if (!satisfied) {
        contradictions.push({
          br: br.id,
          ac: ac.id,
          field,
          reason: `${br.id} requires ${field} ${operator} ${value} but ${ac.id} accepts ${field} = ${acValue}`
        });
      }
    }
  }

  return contradictions;
}

// Atomicity: a contract must declare ONE user story with ONE goal, and stay
// within a budget calibrated on the real corpus (max 9 BR / 8 AC historically).
const ATOMICITY_BUDGET = { businessRules: 7, acceptanceCriteria: 8, alternativeFlows: 5, steps: 9 };

// Template markers left behind by `sdd create_contract` or `sdd split`.
const PLACEHOLDER_MARKERS = [
  '[completar',
  '[quién]',
  '[quien]',
  '[un solo objetivo]',
  '[beneficio esperado]',
  '[condition]',
  '[result]',
  '[Verifiable invariant]',
  '[context]',
  '[action]',
  '[expected result]',
  '[Entity]',
  '[relevant attributes]',
  '[entidad]',
  '[invariante verificable]',
  '[contexto]',
  '[resultado esperado]',
  '[condición]',
  '[condicion]'
];

// Reports a multi-goal story only when two infinitives are joined by a connector
// ("crear y aprobar"), which keeps the false-positive rate low in Spanish.
function detectMultiGoal(storySection) {
  const quiero = storySection.match(/^\s*[-*]?\s*(?:Quiero|I want)\s*:?\s*(.+)$/im);
  if (!quiero) return null;

  const line = quiero[1].trim();
  const joined = line.match(/\b\w+(?:ar|er|ir)\b\s*(?:,|\by\b|\be\b|\band\b)\s*\w+(?:ar|er|ir)\b/i);
  return joined ? { line, fragment: joined[0] } : null;
}

function hasWaiver(ambiguitySection, code) {
  const pattern = new RegExp(`^\\s*-\\s*\\[x\\]\\s*${code}\\s*:\\s*\\S`, 'im');
  return pattern.test(ambiguitySection);
}

// Structural checklist per contract type (BR-002).
// The flow section is resolved through aliases, so `## Pasos`, `## Main Flow` and
// `## Reproduction Steps` are all valid for the same rule.
function validateGateStructure(text, contractId, fileName) {
  const type = inferContractType(contractId, text, fileName);
  const isFix = type === 'fix';
  const issues = [];

  const steps = countNumberedSteps(extractSection(text, 'flow'));
  if (steps < 3) issues.push(`Flow section must have at least 3 numbered steps (found ${steps}).`);

  if (!isFix && collectSectionIds(text, 'alternativeFlows', 'AF').length < 1) {
    issues.push('Alternative Flows must declare at least 1 AF-XX or state "ninguno".');
  }
  if (!isFix && collectSectionIds(text, 'businessRules', 'BR').length < 1) {
    issues.push('Business Rules must declare at least 1 BR-XXX.');
  }
  if (collectSectionIds(text, 'acceptanceCriteria', 'AC').length < 1) {
    issues.push('Acceptance Criteria must declare at least 1 AC-XXX.');
  }

  const ambiguity = extractSection(text, 'ambiguityLog');
  if ((ambiguity.match(/^\s*-\s*\[ \]/gm) || []).length > 0) {
    issues.push('Ambiguity Log has unresolved items (- [ ]).');
  }

  const assumptions = extractSection(text, 'inferredAssumptions');
  if (assumptions && (assumptions.match(/^\s*-\s*\[ \]/gm) || []).length > 0) {
    issues.push('Inferred Assumptions has open items (- [ ]).');
  }

  // Atomicity checks apply while the contract is still in Gate, so already
  // approved/resolved contracts are never retroactively invalidated.
  const isDraft = /^#\s*Status:\s*DRAFT\s*$/m.test(text);

  if (isDraft) {
    const placeholders = PLACEHOLDER_MARKERS.filter(marker => text.includes(marker));
    if (placeholders.length > 0) {
      const shown = placeholders.slice(0, 3).join(', ');
      issues.push(`PLACEHOLDER: the contract still contains template text (${shown}${placeholders.length > 3 ? ', …' : ''}).`);
    }

    const story = extractSection(text, 'userStory');
    if (!story) {
      if (!hasWaiver(ambiguity, 'STORY-OK')) {
        issues.push('STORY_MISSING: a User Story (Como / Quiero / Para) is required before approval.');
      }
    } else if (!isFix && !hasWaiver(ambiguity, 'STORY-OK')) {
      const multiGoal = detectMultiGoal(story);
      if (multiGoal) {
        issues.push(`STORY_MULTI_GOAL: "${multiGoal.fragment}" declares more than one goal.`);
      }
    }

    if (!hasWaiver(ambiguity, 'BUDGET-OK')) {
      const brCount = collectSectionIds(text, 'businessRules', 'BR').length;
      const acCount = collectSectionIds(text, 'acceptanceCriteria', 'AC').length;
      const afCount = collectSectionIds(text, 'alternativeFlows', 'AF').length;
      const over = [];

      if (brCount > ATOMICITY_BUDGET.businessRules) over.push(`${brCount} BR (max ${ATOMICITY_BUDGET.businessRules})`);
      if (acCount > ATOMICITY_BUDGET.acceptanceCriteria) over.push(`${acCount} AC (max ${ATOMICITY_BUDGET.acceptanceCriteria})`);
      if (afCount > ATOMICITY_BUDGET.alternativeFlows) over.push(`${afCount} AF (max ${ATOMICITY_BUDGET.alternativeFlows})`);
      if (steps > ATOMICITY_BUDGET.steps) over.push(`${steps} steps (max ${ATOMICITY_BUDGET.steps})`);

      if (over.length > 0) {
        issues.push(`BUDGET_EXCEEDED: ${over.join(', ')} — split the contract or record a BUDGET-OK waiver.`);
      }
    }
  }

  return { type, isFix, issues };
}

// ---------------------------------------------------------------------------
// Traceability (FIX-0005): one corpus and one coverage rule shared by
// `sdd review` and `sdd_audit_traceability`, read from the project's own
// configuration instead of this repository's folders.
// ---------------------------------------------------------------------------

const DEFAULT_TEST_DIRS = ['test-sandbox', 'tests', 'test'];
const TEST_EXTENSIONS = ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.java', '.py'];

function readProjectConfig(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, '.sdd', 'config.json'), 'utf8')) || {};
  } catch (error) {
    return {};
  }
}

function configuredDirs(config, key, fallback) {
  return Array.isArray(config[key]) && config[key].length > 0 ? config[key] : fallback;
}

function walkFiles(root, dirs, visit) {
  const walk = dir => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (TEST_EXTENSIONS.some(extension => entry.name.endsWith(extension))) visit(full);
    }
  };
  for (const dir of dirs) {
    const full = path.join(root, dir);
    if (fs.existsSync(full)) walk(full);
  }
}

function collectTestCorpus(root, testDirs) {
  const files = [];
  walkFiles(root, testDirs, full => {
    const text = fs.readFileSync(full, 'utf8');
    const titles = [];
    for (const match of text.matchAll(/\b(?:test|it|describe)\s*\(\s*['"`]([^'"`]+)['"`]/g)) {
      titles.push(match[1]);
    }
    // JUnit display names, and Java/Python test names (FEAT_0001_AC_001 reads as FEAT-0001-AC-001).
    for (const match of text.matchAll(/@DisplayName\s*\(\s*"([^"]+)"/g)) titles.push(match[1]);
    for (const match of text.matchAll(/(?:\bvoid|^\s*(?:async\s+)?def)\s+(\w+)\s*\(/gm)) titles.push(match[1].replace(/_/g, '-'));
    files.push({ file: path.relative(root, full), text, titles });
  });
  return files;
}

// Criteria declared as list items (`- BR-001: …`), not every mention of an ID.
function declaredCriteria(text, sectionKey, prefix) {
  return extractSection(text, sectionKey)
    .split('\n')
    .map(line => (line.match(new RegExp(`^\\s*-\\s*(${prefix}-\\d+):`)) || [])[1])
    .filter(Boolean);
}

function computeTraceability(root) {
  const config = readProjectConfig(root);
  const testDirs = configuredDirs(config, 'test_dirs', DEFAULT_TEST_DIRS);
  const corpus = collectTestCorpus(root, testDirs);
  const contractsDir = path.join(root, 'contracts');
  const rows = [];
  let contractsInspected = 0;
  let entitiesText = '';

  const files = fs.existsSync(contractsDir)
    ? fs.readdirSync(contractsDir).filter(name => name.toLowerCase().endsWith('.md'))
    : [];

  for (const file of files) {
    const text = readContractText(path.join(contractsDir, file));
    if (!isContractText(text)) continue;
    contractsInspected += 1;
    entitiesText += `\n${extractSection(text, 'entities')}`;

    const id = readHeaderField(text, 'ID') || file.replace(/\.md$/, '');
    const items = [
      ...declaredCriteria(text, 'businessRules', 'BR').map(itemId => ({ kind: 'BR', id: itemId })),
      ...declaredCriteria(text, 'acceptanceCriteria', 'AC').map(itemId => ({ kind: 'AC', id: itemId }))
    ];
    if (items.length === 0) continue;

    // A test only counts for this contract when its file names the contract, so
    // two contracts sharing `BR-001` do not absorb each other's coverage.
    const scoped = corpus.filter(entry => new RegExp(`\\b${escapeRegExp(id)}\\b`).test(entry.text));
    const scopedTitles = scoped.flatMap(entry => entry.titles).join('\n');
    const covered = items.filter(item => scoped.length > 0 && new RegExp(`\\b${item.id}\\b`).test(scopedTitles));

    rows.push({
      id,
      status: readHeaderField(text, 'Status') || 'UNKNOWN',
      scoped: scoped.length > 0,
      scopedFiles: scoped.length,
      total: items.length,
      covered: covered.length,
      brTotal: items.filter(item => item.kind === 'BR').length,
      brCovered: covered.filter(item => item.kind === 'BR').length,
      acTotal: items.filter(item => item.kind === 'AC').length,
      acCovered: covered.filter(item => item.kind === 'AC').length,
      orphans: items.filter(item => !covered.includes(item)).map(item => item.id)
    });
  }

  rows.sort((a, b) => (a.covered / a.total) - (b.covered / b.total) || a.id.localeCompare(b.id));

  const criteria = rows.reduce((sum, row) => sum + row.total, 0);
  const coveredCount = rows.reduce((sum, row) => sum + row.covered, 0);

  // Domain files no contract declares in "Entities Affected"; only meaningful
  // when the project says where its source lives (FIX-0005 BR-003).
  const sourceDirsConfigured = Array.isArray(config.source_dirs) && config.source_dirs.length > 0;
  const untrackedDomainFiles = [];
  if (sourceDirsConfigured) {
    walkFiles(root, config.source_dirs, full => {
      if (!entitiesText.includes(path.basename(full))) untrackedDomainFiles.push(path.relative(root, full));
    });
  }

  return {
    testDirs,
    corpusFiles: corpus.length,
    contractsInspected,
    rows,
    summary: {
      contracts: rows.length,
      criteria,
      covered: coveredCount,
      orphans: criteria - coveredCount,
      coverage: criteria > 0 ? Math.round((coveredCount / criteria) * 1000) / 10 : 0,
      unscoped: rows.filter(row => !row.scoped).length
    },
    orphanSpecs: rows.flatMap(row => row.orphans.map(orphan => `${row.id}:${orphan}`)),
    sourceDirsConfigured,
    untrackedDomainFiles
  };
}

// ---------------------------------------------------------------------------
// Local usage telemetry (FEAT-0008)
// Counts real tool invocations in `.sdd/usage.json`. 100% local: no network, no
// global aggregation. Never stores arguments, file paths, contract content or PII
// (BR-006, BR-007).
// ---------------------------------------------------------------------------

const USAGE_SCHEMA_VERSION = 1;
const MAX_TRACKED_CLIENTS = 50;
const MAX_SESSIONS = 50;
let telemetryWarning = null;

function defaultUsage() {
  return {
    schema_version: USAGE_SCHEMA_VERSION,
    first_seen: null,
    last_updated: null,
    sessions: 0,
    session_log: [],
    clients: {},
    sources: { mcp: 0, cli: 0 },
    by_type: { feature: 0, fix: 0, unknown: 0 },
    cli_commands: {},
    tools: {},
    totals: { calls: 0, errors: 0 }
  };
}

function readUsage() {
  if (!fs.existsSync(USAGE_FILE)) {
    return { usage: defaultUsage(), source: 'defaults' };
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
    if (!parsed || parsed.schema_version !== USAGE_SCHEMA_VERSION) {
      return { usage: defaultUsage(), source: 'defaults' };
    }
    const base = defaultUsage();
    return {
      usage: {
        ...base,
        ...parsed,
        tools: { ...(parsed.tools || {}) },
        clients: { ...(parsed.clients || {}) },
        totals: { ...base.totals, ...(parsed.totals || {}) }
      },
      source: 'file'
    };
  } catch (error) {
    return { usage: defaultUsage(), source: 'defaults', warning: `usage.json unreadable (${error.message})` };
  }
}

function writeUsageAtomic(usage) {
  const dir = path.dirname(USAGE_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${USAGE_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(usage, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, USAGE_FILE);
}

function recordToolCall(toolName, succeeded, meta = {}) {
  const { usage } = readUsage();
  const now = new Date().toISOString();

  usage.first_seen = usage.first_seen || now;
  usage.last_updated = now;
  usage.totals.calls += 1;
  if (!succeeded) usage.totals.errors += 1;
  usage.tools[toolName] = (usage.tools[toolName] || 0) + 1;

  // Origin: MCP client traffic vs the CLI (both are real usage of the methodology).
  const source = meta.source === 'cli' ? 'cli' : 'mcp';
  if (!usage.sources) usage.sources = { mcp: 0, cli: 0 };
  usage.sources[source] = (usage.sources[source] || 0) + 1;

  // Work type: which contracts this invocation was serving.
  const type = meta.type === 'fix' ? 'fix' : meta.type === 'feature' ? 'feature' : null;
  if (!usage.by_type) usage.by_type = { feature: 0, fix: 0, unknown: 0 };
  usage.by_type[type || 'unknown'] = (usage.by_type[type || 'unknown'] || 0) + 1;

  // CLI command breakdown (status/validate/next/report/new).
  if (meta.command) {
    if (!usage.cli_commands) usage.cli_commands = {};
    usage.cli_commands[meta.command] = (usage.cli_commands[meta.command] || 0) + 1;
  }

  // Attribute the call to the most recent session. Sessions belong to MCP clients;
  // CLI invocations are counted in `sources.cli` but do not inflate a session.
  if (source === 'mcp' && Array.isArray(usage.session_log) && usage.session_log.length > 0) {
    const session = usage.session_log[usage.session_log.length - 1];
    session.calls = (session.calls || 0) + 1;
    session.last_call_at = now;
  }

  writeUsageAtomic(usage);
}

function recordDeclaredClient(clientInfo) {
  const { usage } = readUsage();
  const now = new Date().toISOString();
  const name = clientInfo && clientInfo.name ? String(clientInfo.name).slice(0, 80) : null;
  const version = clientInfo && clientInfo.version ? String(clientInfo.version).slice(0, 40) : null;

  usage.first_seen = usage.first_seen || now;
  usage.last_updated = now;
  usage.sessions += 1;

  const key = name ? `${name}${version ? `@${version}` : ''}` : 'cliente no declarado';
  const tracked = Object.keys(usage.clients).length;
  if (tracked < MAX_TRACKED_CLIENTS || usage.clients[key] !== undefined) {
    usage.clients[key] = (usage.clients[key] || 0) + 1;
  }

  // Bounded session history: dates, client and call counts only (no PII).
  if (!Array.isArray(usage.session_log)) usage.session_log = [];
  usage.session_log.push({ started_at: now, client: key, calls: 0, last_call_at: now });
  if (usage.session_log.length > MAX_SESSIONS) {
    usage.session_log = usage.session_log.slice(-MAX_SESSIONS);
  }

  writeUsageAtomic(usage);
}

// ---------------------------------------------------------------------------
// Structured run events (append-only NDJSON)
// The markdown `.log` files are for humans; this ledger is for tools (report,
// dashboards, future graph views). One JSON object per line, never rewritten.
// ---------------------------------------------------------------------------

function appendRunEvent(contractId, event) {
  try {
    const dir = path.join(SDD_RUNS_DIR, contractId);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'events.ndjson'), `${JSON.stringify(event)}\n`, 'utf8');
  } catch (error) {
    telemetryWarning = `run events: ${error.message}`;
  }
}

// Tool definitions for MCP tools/list
const TOOLS = [
  {
    name: 'sdd_create_contract',
    description: 'Creates a new SDD-GL specification contract in DRAFT mode.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title or short summary of the work item' },
        type: { type: 'string', enum: ['FEAT', 'FIX'], description: 'Contract type' },
        area: { type: 'string', description: 'Optional area with its own numbering, e.g. UI -> FIX-UI-001' },
        gate_mode: { type: 'string', enum: ['EXPRESS', 'STRICT'], description: 'Gate governance profile' },
        intent: { type: 'string', description: 'Problem statement and expected outcome' }
      },
      required: ['title', 'type']
    }
  },
  {
    name: 'sdd_validate_gate',
    description: 'Validates structural completeness and checks internal consistency of a contract in DRAFT mode.',
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string', description: 'Contract ID (e.g. FEAT-0001 or FIX-0001)' }
      },
      required: ['contract_id']
    }
  },
  {
    name: 'sdd_step_loop',
    description: 'Executes a deterministic step in the Loop phase and records a Glass Box audit entry.',
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string', description: 'Target contract ID in APPROVED status' },
        item_id: { type: 'string', description: 'Specific criterion/layer ID, "auto" for the next item, or "all" with verify to check every open item' },
        layer: {
          type: 'string',
          enum: ['functional', 'static', 'security', 'arch'],
          description: 'Disambiguates rows that share a name across layers (e.g. the four "Main Flow" rows).'
        },
        result: {
          type: 'string',
          enum: ['PASS', 'FAIL', 'BLOCKED', 'NOT_WRITABLE'],
          description: 'Outcome the agent obtained for this item. When omitted, the item is claimed (⏳) and its context returned.'
        },
        evidence: { type: 'string', description: 'Test/runner output backing the reported result (required and non-empty for PASS)' },
        verify: {
          type: 'boolean',
          description: 'Run the project command of the layer and record its real result (origin: verified) instead of claiming the item.'
        }
      },
      required: ['contract_id']
    }
  },
  {
    name: 'sdd_log_ambiguity',
    description: 'Records an unresolved blocker in the Ambiguity Log and transitions contract back to DRAFT/GATE.',
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string', description: 'Contract ID' },
        item_id: { type: 'string', description: 'Criterion ID that failed, or "auto" for the item in progress (⏳)' },
        layer: { type: 'string', description: 'Optional layer (functional, static, security, arch) when several rows share the item name' },
        reason: { type: 'string', description: 'Precise description of the ambiguity or missing design decision' }
      },
      required: ['contract_id', 'item_id', 'reason']
    }
  },
  {
    name: 'sdd_get_status',
    description: 'Returns the consolidated dashboard status of all contracts in the project.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'sdd_get_metrics',
    description: 'Returns First-Pass Quality Rates (FPQR), retry averages, and layer success rates.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'sdd_audit_traceability',
    description: 'Audits traceability between contracts and active codebase (orphan specs vs untracked code).',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'sdd_generate_dashboard',
    description: 'Compiles project telemetry and generates the Living Visual Dashboard in .sdd/dashboard.html.',
    inputSchema: { type: 'object', properties: {} }
  }
];

// Spec body of a new contract. This is the only template: `sdd new`, the MCP tool,
// the slash commands and the skills all go through it (FIX-0011).
function contractBody(type, args) {
  const intent = args.intent || '[completar: qué problema resuelve]';
  const story = `## User Story
- Como: [quién]
- Quiero: [un solo objetivo]
- Para: [beneficio esperado]`;
  const closing = `## Inferred Assumptions
- [x] Ninguno

## Ambiguity Log
- [x] Ninguno

## Completion Map
# (generado por el Loop al transicionar a Mode: LOOP)
`;

  if (type === 'FIX') {
    return `## Intent
${intent}

${story}

## Reproduction Steps
1. [completar: estado inicial]
2. [completar: acción que dispara el bug]
3. [completar: dónde se observa]

## Current Behavior
[completar: qué pasa hoy]

## Expected Behavior
[completar: qué debería pasar]

## Business Rules
<!-- Opcional: solo si el bug involucra una regla de negocio. -->

## Acceptance Criteria
- AC-001: GIVEN [context] WHEN [action] THEN [expected result]
<!-- El test de AC-001 tiene que fallar hoy y pasar después del fix. -->

## Entities Affected
- [Entity]: [relevant attributes]

${closing}`;
  }

  return `## Intent
${intent}

${story}

## Use Case
**Actor:** Developer
**Goal:** ${args.title}

### Main Flow
1. Step 1
2. Step 2
3. Step 3

### Alternative Flows
- AF-01: [condition] -> [result]

## Business Rules
- BR-001: [Verifiable invariant]

## Acceptance Criteria
- AC-001: GIVEN [context] WHEN [action] THEN [expected result]

## Entities Affected
- [Entity]: [relevant attributes]

${closing}`;
}

// Tool handlers
// Every invocation is counted locally (FEAT-0008). Telemetry is best-effort: a broken
// ledger must never fail a tool call, but the failure is captured instead of swallowed.
// ---------------------------------------------------------------------------
// Loop engine shared by reported and verified steps
// ---------------------------------------------------------------------------

// Checks that the contract can run and returns its text and Completion Map lines, or
// `refused` with the answer for the caller.
function openLoop(contractId, filepath) {
  let text = readContractText(filepath);

  // AF-01: Contract must be APPROVED + LOOP
  if (!isLoopEnabled(text)) {
    return { refused: {
      contract_id: contractId,
      item_status: 'NOT_WRITABLE',
      reason: 'Contract is not in APPROVED / LOOP mode.'
    } };
  }

  // FIX-0004: the spec must still be the one the human approved. Contracts
  // approved by hand or with the previous fingerprint format are not checked.
  const approval = approvalDrift(text);
  if (approval.drifted) {
    const reason = `La spec cambió después de aprobarse (Approved-Hash ${approval.approved}, actual ${approval.current}). Revisar el cambio y volver a aprobar.`;
    dispatchToolCall('sdd_log_ambiguity', { contract_id: contractId, item_id: 'SPEC', reason });
    return { refused: {
      contract_id: contractId,
      item_status: 'NOT_WRITABLE',
      reason,
      transitioned_to: 'Status: DRAFT / Mode: GATE'
    } };
  }

  // Reconcile the map with the current spec before claiming: only the items
  // whose own criterion changed go back to ❌.
  const reconciliation = reconcileContract(contractId);
  if (reconciliation && reconciliation.changed) {
    text = readContractText(filepath);
  }

  // Completion Map: reuse it when present, otherwise build and persist it from the
  // inference table in protocol/contract.md (FEAT-0007 Main Flow step 2).
  const readMapLines = (source) => {
    const match = source.match(/## Completion Map\n([\s\S]*?)(?:\n## |\n*$)/);
    if (!match) return [];
    return match[1].split('\n').map(l => l.trim()).filter(l => l.startsWith('# ') && l.includes('|'));
  };

  let mapLines = readMapLines(text);

  if (mapLines.length < 2) {
    const built = buildCompletionMap(text, contractId);
    if (!built) {
      return { refused: {
        contract_id: contractId,
        item_status: 'BLOCKED',
        reason: 'No inferable criteria (Main Flow / AF / BR / AC) to build a Completion Map.'
      } };
    }

    text = /##\s+Completion Map/.test(text)
      ? text.replace(/##\s+Completion Map\n[\s\S]*$/, `## Completion Map\n${built}\n`)
      : `${text.trimEnd()}\n\n## Completion Map\n${built}\n`;

    writeContractText(filepath, text);
    mapLines = readMapLines(text);
    // First build: store the baseline hashes so later edits can be reconciled.
    writeContractState(contractId, computeCriteriaHashes(text));
  }

  return { text, mapLines };
}

// Writes one outcome to the map, the metrics, the audit log and the run ledger.
// FEAT-0041 BR-001: `origin` is decided by the code path, never by the caller's evidence.
function recordResult({ contractId, filepath, row, itemStatus, evidence, origin, verification }) {
  const previousStatus = row.status;
  const newStatus = RESULT_TO_STATUS[itemStatus];
  const text = readContractText(filepath);

  // BR-002: mutate exactly the target line, and only when the state changes.
  const statusChanged = newStatus !== previousStatus;
  if (statusChanged) {
    writeContractText(filepath, text.replace(row.raw, () => row.raw.replace(`| ${previousStatus}`, `| ${newStatus}`)));
  }

  // FEAT-0016 BR-003 / AF-02: the metrics ledger is updated atomically with the
  // step. If it cannot be written, the step is refused and the contract change
  // is rolled back instead of leaving the two records out of sync.
  try {
    recordStepOutcome(row.layer, itemStatus, statusChanged && isContractFullyComplete(readContractText(filepath)), origin);
  } catch (e) {
    if (statusChanged) writeContractText(filepath, text);
    return { error: `Cannot update .sdd/metrics.json: ${e.message}` };
  }

  // BR-004: audit log under .sdd/runs/<contract_id>/ with an identifiable item name.
  const contractRunsDir = path.join(SDD_RUNS_DIR, contractId);
  fs.mkdirSync(contractRunsDir, { recursive: true });
  const now = new Date().toISOString();
  const safeItemName = row.name.replace(/[^A-Za-z0-9._-]+/g, '-');
  const layerSuffix = row.name === 'Main Flow' && row.layer !== 'functional' ? `-${row.layer}` : '';
  const auditPath = path.join(contractRunsDir, `${safeItemName}${layerSuffix}-${now.replace(/[:.]/g, '-')}.log`);
  fs.writeFileSync(auditPath, `# EXECUTION AUDIT: ${contractId}
# Timestamp: ${now}
# Item: ${row.name}
# Layer: ${row.layer}
# Test ID: ${row.testId}
# Agent: ${row.agent}
# Previous Status: ${previousStatus}
# New Status: ${newStatus}
# Result: ${itemStatus}
# Origin: ${origin}
# Evidence:
${evidence}
`, 'utf8');

  appendRunEvent(contractId, {
    ts: now,
    contract: contractId,
    item: row.name,
    layer: row.layer,
    test_id: row.testId,
    agent: row.agent,
    event: 'RESULT',
    result: itemStatus,
    origin,
    previous_status: previousStatus,
    new_status: newStatus,
    evidence: String(evidence).slice(0, 500),
    ...(verification ? { verification } : {}),
    audit_log_path: auditPath
  });

  return { newStatus, auditPath };
}

function readGitState() {
  const git = (...gitArgs) => execFileSync('git', gitArgs, { cwd: PROJECT_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 10000 }).trim();
  try {
    return { commit: git('rev-parse', '--short', 'HEAD'), dirty: git('status', '--porcelain') !== '' };
  } catch (error) {
    return { commit: null, dirty: null }; // no git, or no commit yet
  }
}

// FEAT-0040 BR-001: what a green functional suite proves. A criterion needs a test whose
// title names the contract and the criterion; the Main Flow, a test that names the contract.
function provenBySuite(contractId) {
  const config = readProjectConfig(PROJECT_ROOT);
  const names = (title, id) => new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(id)}(?![A-Za-z0-9])`).test(title);
  const titles = collectTestCorpus(PROJECT_ROOT, configuredDirs(config, 'test_dirs', DEFAULT_TEST_DIRS))
    .flatMap(entry => entry.titles)
    .filter(title => names(title, contractId));
  return row => (row.name === 'Main Flow' ? titles.length > 0 : titles.some(title => names(title, row.name)));
}

// Runs the command of each layer once and records what it proves. `attempted` says which
// rows a failure counts against (BR-004).
function verifyRows(contractId, filepath, rows, attempted) {
  if (process.env.SDD_LOOP_ACTIVE === '1') {
    return { blocked: 'Recursive verification detected (the verification command invoked sdd_step_loop). Report the outcome explicitly with result/evidence.' };
  }

  const runs = [];
  const items = [];
  const git = readGitState();
  for (const layer of [...new Set(rows.map(row => row.layer))]) {
    const layerRows = rows.filter(row => row.layer === layer);
    const leave = (row, reason) => items.push({ item: row.name, layer, status: row.status, result: null, reason });
    const command = resolveLayerCommand(layer);
    if (!command) {
      const reason = `No verification command configured for layer "${layer}". Set commands.${layer} in .sdd/config.json or SDD_LOOP_CMD_${layer.toUpperCase()}.`;
      runs.push({ layer, command: null, reason });
      layerRows.forEach(row => leave(row, reason));
      continue;
    }

    // FIX-0015: a command that hangs must not take the server with it.
    const timeoutMs = timeoutFrom(process.env.SDD_LOOP_TIMEOUT_MS);
    const env = { ...process.env, SDD_LOOP_ACTIVE: '1' };
    delete env.SDD_PROJECT_ROOT; // the command runs in the project; its own tests pick their roots
    const started = Date.now();
    const run = runCommand(command, { cwd: PROJECT_ROOT, env, timeoutMs });
    const passed = run.status === 0 && !run.timedOut;
    const exit = run.timedOut ? 'timeout' : run.status === null ? 'error' : run.status;
    const output = passed ? tailOutput(run.stdout) : `${tailOutput(run.stdout)}\n${tailOutput(run.stderr)}`;
    const verification = { command, exit_code: exit, duration_ms: Date.now() - started, ...git };
    const timeoutReason = run.timedOut
      ? `Timeout: "${command}" did not finish within ${timeoutMs} ms and was stopped. Change the limit with SDD_LOOP_TIMEOUT_MS.`
      : null;
    runs.push({ layer, ...verification, passed, ...(passed ? {} : { output: `${timeoutReason ? `${timeoutReason}\n` : ''}${output.trim()}` }) });

    const revision = git.commit ? `${git.commit}${git.dirty ? ' (con cambios sin commitear)' : ''}` : 'sin git';
    const evidence = `command: ${command}\nexit: ${exit}\n${timeoutReason ? `${timeoutReason}\n` : ''}${output}\ncommit: ${revision}`;
    const proves = passed && layer === 'functional' ? provenBySuite(contractId) : () => true;
    for (const row of layerRows) {
      if (passed && !proves(row)) {
        leave(row, row.name === 'Main Flow'
          ? `No test title names ${contractId}.`
          : `No test title names ${contractId} and ${row.name}.`);
        continue;
      }
      if (!passed && !attempted(row)) {
        leave(row, timeoutReason || `"${command}" failed (exit ${exit}).`);
        continue;
      }
      const result = passed ? 'PASS' : 'FAIL';
      const recorded = recordResult({ contractId, filepath, row, itemStatus: result, evidence, origin: 'verified', verification });
      if (recorded.error) return { blocked: recorded.error };
      items.push({
        item: row.name, layer, status: recorded.newStatus, result, audit_log_path: recorded.auditPath,
        ...(passed ? {} : { reason: timeoutReason || `"${command}" failed (exit ${exit}).` })
      });
    }
  }
  return { runs, items };
}

function readRunEvents(contractId, runsDir = SDD_RUNS_DIR) {
  try {
    return fs.readFileSync(path.join(runsDir, contractId, 'events.ndjson'), 'utf8').split('\n').flatMap(line => {
      try {
        const event = JSON.parse(line);
        return event ? [event] : [];
      } catch (error) {
        return [];
      }
    });
  } catch (error) {
    return [];
  }
}

// FEAT-0041: who closed each ✅ row. Results recorded before origins existed are declared.
function rowOrigins(contractId, rows, runsDir = SDD_RUNS_DIR) {
  const last = new Map();
  for (const event of readRunEvents(contractId, runsDir)) {
    if (event.event === 'RESULT') last.set(`${event.item}|${event.test_id}`, event);
  }
  return rows.map(row => {
    if (row.status !== '✅') return null;
    const event = last.get(`${row.name}|${row.testId}`);
    return event && event.result === 'PASS' && event.origin === 'verified' ? 'verified' : 'declared';
  });
}

function handleToolCall(name, args, meta = {}) {
  const result = dispatchToolCall(name, args);

  // Telemetry never creates project state: in an uninitialized project a read-only
  // call leaves the directory untouched, and SDD_TELEMETRY=off disables it entirely.
  try {
    if (TELEMETRY_ENABLED && stateDirExists()) {
      recordToolCall(name, !(result && result.error), meta);
    }
  } catch (error) {
    telemetryWarning = error.message;
  }

  return result;
}

function dispatchToolCall(name, args) {
  switch (name) {
    case 'sdd_create_contract': {
      const type = args.type.toUpperCase();
      const area = String(args.area || '').trim().toUpperCase();
      if (area && !AREA_PATTERN.test(area)) {
        return { error: `Área inválida "${args.area}": usá letras A-Z y dígitos, empezando con letra (UI, VENTAS2, UI-MOBILE).` };
      }
      ensureWritableDirs();
      const id = computeNextContractId(collectUsedContractIds(CONTRACTS_DIR), type, area);
      const gateMode = args.gate_mode || (type === 'FIX' ? 'EXPRESS' : 'STRICT');
      const filepath = path.join(CONTRACTS_DIR, `${id}.md`);

      // Never overwrite an existing contract file (BR-002)
      if (fs.existsSync(filepath)) {
        return { error: `Contract ${id} already exists. Aborting to avoid overwrite.` };
      }

      const content = `# CONTRACT: ${args.title}
# ID: ${id}
# Status: DRAFT
# Mode: GATE
# Gate-Mode: ${gateMode}

${contractBody(type, args)}`;
      writeContractText(filepath, content);
      return { success: true, contract_id: id, path: filepath, gate_mode: gateMode };
    }

    case 'sdd_validate_gate': {
      const filepath = resolveContractFile(args.contract_id);
      if (!filepath) {
        return { error: `Contract ${args.contract_id} not found.` };
      }
      const text = readContractText(filepath);
      const isDraft = /^# Status:\s*DRAFT\s*$/m.test(text);
      const { type, isFix, issues } = validateGateStructure(text, args.contract_id, path.basename(filepath));
      const contradictions = detectContradictions(text);

      // AF-02 wins over AF-01: a contradiction is reported even when the shape is incomplete.
      const status = contradictions.length > 0
        ? 'CONTRADICTION_DETECTED'
        : issues.length === 0 ? 'READY_FOR_APPROVAL' : 'INCOMPLETE';

      return {
        contract_id: args.contract_id,
        contract_file: path.basename(filepath),
        status,
        type,
        is_draft: isDraft,
        is_fix: isFix,
        missing: issues,
        blocking_issues: issues,
        contradictions
      };
    }

    case 'sdd_step_loop': {
      const filepath = resolveContractFile(args.contract_id);
      if (!filepath) return { error: `Contract ${args.contract_id} not found.` };
      ensureWritableDirs();

      const session = openLoop(args.contract_id, filepath);
      if (session.refused) return session.refused;
      const { text, mapLines } = session;

      // Determine column layout from the header line (first map line).
      // Header formats:
      //   4-col: # [item-id]|[test-id]|[agente]|[status]
      //   5-col: # [item-id]|[layer]|[test-id]|[agente]|[status]
      const headerParts = mapLines[0].split('|').map(p => p.trim());
      const hasLayerColumn = headerParts.length >= 5;

      // Helper: parse a map line into { name, layer, testId, agent, status }
      const parseMapLine = (line) => {
        const p = line.split('|').map(s => s.trim());
        const status = p[p.length - 1];
        let name, testId, layer, agent;
        if (hasLayerColumn) {
          name = p[0].replace('# ', '');
          layer = p[1];
          testId = p[2];
          agent = p[3];
        } else {
          name = p[0].replace('# ', '');
          testId = p[1];
          agent = p[2];
          layer = 'functional';
          if (testId.includes('static')) layer = 'static';
          else if (testId.includes('security')) layer = 'security';
          else if (testId.includes('arch')) layer = 'arch';
        }
        return { name, testId, layer, agent, status, raw: line };
      };

      const parsedLines = mapLines.slice(1).map(parseMapLine);

      // FEAT-0040: verify every open item, running each layer command once.
      if (args.verify && args.item_id === 'all') {
        const open = parsedLines.filter(line => line.status !== '✅');
        const run = verifyRows(args.contract_id, filepath, open, line => line.status === '⏳');
        if (run.blocked) return { contract_id: args.contract_id, item_status: 'BLOCKED', reason: run.blocked };
        const closed = run.items.filter(item => item.status === '✅').length;
        return {
          contract_id: args.contract_id,
          item_status: closed === open.length ? 'PASS' : 'INCOMPLETE',
          closed,
          open: open.length - closed,
          progress: { total: parsedLines.length, done: parsedLines.length - open.length + closed },
          runs: run.runs,
          items: run.items
        };
      }

      // Find target item
      const itemId = args.item_id || 'auto';
      let targetLineIndex = -1;
      let targetLine = '';
      let itemIdFound = '';

      if (itemId === 'auto') {
        // Resume from the first ⏳ (interrupted run), otherwise the first ❌.
        const preferred = parsedLines.findIndex(line => line.status === '⏳') !== -1
          ? '⏳'
          : '❌';
        for (let i = 0; i < parsedLines.length; i++) {
          if (parsedLines[i].status === preferred) {
            targetLineIndex = i;
            targetLine = parsedLines[i].raw;
            itemIdFound = parsedLines[i].name;
            break;
          }
        }
        if (targetLineIndex === -1) {
          return {
            contract_id: args.contract_id,
            item_status: 'BLOCKED',
            reason: 'No pending items (❌/⏳) found in Completion Map.'
          };
        }
      } else {
        // Find a specific item. `layer` disambiguates the four rows that share the
        // "Main Flow" name (functional/static/security/arch).
        const wantedLayer = args.layer ? String(args.layer).trim() : null;
        for (let i = 0; i < parsedLines.length; i++) {
          const candidate = parsedLines[i];
          const nameMatches = candidate.name === itemId;
          const layerMatches = !wantedLayer || candidate.layer === wantedLayer;
          if (nameMatches && layerMatches) {
            targetLineIndex = i;
            targetLine = candidate.raw;
            itemIdFound = itemId;
            break;
          }
        }
        if (targetLineIndex === -1) {
          return {
            contract_id: args.contract_id,
            item_status: 'BLOCKED',
            reason: wantedLayer
              ? `Item ${itemId} not found in layer "${wantedLayer}" of the Completion Map.`
              : `Item ${itemId} not found in Completion Map.`
          };
        }
      }

      // Parse the target line
      const parsed = parseMapLine(targetLine);
      const currentStatus = parsed.status;
      const testId = parsed.testId;
      const layer = parsed.layer;

      // BR-005: Idempotency - if already ✅, don't change
      if (currentStatus === '✅') {
        return {
          contract_id: args.contract_id,
          item_id: itemIdFound,
          item_status: 'PASS',
          previous_status: currentStatus,
          new_status: currentStatus,
          reason: 'Item already completed (idempotent).'
        };
      }

      // FEAT-0007 BR-001 / AC-001: claim mode. Without `result` (and without the
      // explicit legacy `verify` flag) the server persists `⏳` and returns the item
      // context; the agent does the work and reports back with result + evidence.
      // The server never executes tests on its own in this path.
      if (!args.result && !args.verify) {
        const claimedText = text.replace(targetLine, targetLine.replace(`| ${currentStatus}`, '| ⏳'));
        if (claimedText !== text) writeContractText(filepath, claimedText);

        const contractRunsDir = path.join(SDD_RUNS_DIR, args.contract_id);
        if (!fs.existsSync(contractRunsDir)) fs.mkdirSync(contractRunsDir, { recursive: true });
        const claimTimestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const claimName = String(itemIdFound).replace(/[^A-Za-z0-9._-]+/g, '-');
        const claimLogPath = path.join(contractRunsDir, `${claimName}-${claimTimestamp}.claim.log`);
        fs.writeFileSync(claimLogPath, `# EXECUTION AUDIT: ${args.contract_id}
# Timestamp: ${new Date().toISOString()}
# Item: ${itemIdFound}
# Layer: ${layer}
# Test ID: ${testId}
# Agent: ${parsed.agent}
# Event: CLAIM
# Previous Status: ${currentStatus}
# New Status: ⏳
`, 'utf8');

        appendRunEvent(args.contract_id, {
          ts: new Date().toISOString(),
          contract: args.contract_id,
          item: itemIdFound,
          layer,
          test_id: testId,
          agent: parsed.agent,
          event: 'CLAIM',
          previous_status: currentStatus,
          new_status: '⏳'
        });

        return {
          contract_id: args.contract_id,
          item_id: itemIdFound,
          layer,
          test_id: testId,
          agent: parsed.agent,
          item_status: 'IN_PROGRESS',
          previous_status: currentStatus,
          new_status: '⏳',
          criterion: extractCriterionText(text, itemIdFound),
          audit_log_path: claimLogPath,
          next_action: 'Execute the criterion, then report back via sdd_step_loop with result (PASS/FAIL/BLOCKED/NOT_WRITABLE) and evidence.'
        };
      }

      // Resolve the real outcome of this step (BR-003). There is deliberately no
      // fallback that writes a PASS without evidence.
      const reported = normalizeReportedResult(args.result);
      if (reported && reported.invalid) {
        return {
          contract_id: args.contract_id,
          item_id: itemIdFound,
          item_status: 'BLOCKED',
          reason: `Invalid result "${reported.invalid}". Expected one of: ${RESULT_VALUES.join(', ')}.`
        };
      }

      let itemStatus;
      let evidence;

      if (reported) {
        // FEAT-0037: a reported PASS needs real evidence; nothing is invented and a
        // refused PASS leaves the contract, the run ledger and the metrics untouched.
        evidence = args.evidence === undefined || args.evidence === null ? '' : String(args.evidence).trim();
        if (reported === 'PASS' && !evidence) {
          return {
            contract_id: args.contract_id,
            item_id: itemIdFound,
            item_status: 'BLOCKED',
            previous_status: currentStatus,
            new_status: currentStatus,
            reason: 'PASS requires evidence: report the real output (test, command or inspection) in evidence.'
          };
        }
        itemStatus = reported;
      } else {
        const run = verifyRows(args.contract_id, filepath, [parsed], () => true);
        if (run.blocked) return { contract_id: args.contract_id, item_id: itemIdFound, item_status: 'BLOCKED', reason: run.blocked };
        const [item] = run.items;
        return {
          contract_id: args.contract_id,
          item_id: itemIdFound,
          item_status: item.result || 'BLOCKED',
          layer,
          audit_log_path: item.audit_log_path,
          previous_status: currentStatus,
          new_status: item.status,
          ...(item.reason ? { reason: item.reason } : {})
        };
      }

      const recorded = recordResult({
        contractId: args.contract_id, filepath, row: parsed, itemStatus, evidence, origin: 'declared'
      });
      if (recorded.error) {
        return { contract_id: args.contract_id, item_id: itemIdFound, item_status: 'BLOCKED', reason: recorded.error };
      }
      return {
        contract_id: args.contract_id,
        item_id: itemIdFound,
        item_status: itemStatus,
        layer,
        audit_log_path: recorded.auditPath,
        previous_status: currentStatus,
        new_status: recorded.newStatus
      };
    }

    case 'sdd_log_ambiguity': {
      const filepath = resolveContractFile(args.contract_id);
      if (!filepath) return { error: `Contract ${args.contract_id} not found.` };
      ensureWritableDirs();
      let text = readContractText(filepath);

      // BR-004: mark the item ❌ in the Completion Map before escalating.
      // FIX-0006: without an explicit item the blocker applies to the item in
      // progress (first ⏳); `layer` picks the row among those sharing a name.
      const map = parseCompletionMap(text);
      const rows = map ? map.rows : [];
      const wantedLayer = args.layer ? String(args.layer).trim() : null;
      const requested = args.item_id && args.item_id !== 'auto' ? String(args.item_id) : null;

      const target = requested
        ? rows.find(row => row.name === requested && (!wantedLayer || row.layer === wantedLayer))
        : rows.find(row => row.status === '⏳' && (!wantedLayer || row.layer === wantedLayer));

      if (!requested && !target) {
        return { error: 'No item in progress (⏳) to block. Pass the item explicitly (--item NAME [--layer LAYER]).' };
      }

      const itemId = target ? target.name : requested;
      let itemMarked = false;
      if (target) {
        const updatedLine = target.raw.replace(/\|\s*(?:✅|⏳|❌)\s*$/, '| ❌');
        text = text.replace(target.raw, updatedLine);
        itemMarked = true;
      }

      // Transition back to DRAFT / GATE (header lines only; `\s*$` would also eat
      // the blank line below — FIX-0010).
      text = text
        .replace(/^# Status:[ \t]*APPROVED[ \t]*$/m, '# Status: DRAFT')
        .replace(/^# Mode:[ \t]*LOOP[ \t]*$/m, '# Mode: GATE');

      // Append the blocker to the Ambiguity Log without destroying existing entries.
      const entry = `- [ ] ${itemId}: ${args.reason}`;
      if (/##\s+Ambiguity Log/.test(text)) {
        text = text.replace(/##\s+Ambiguity Log\s*\n/, match => `${match}${entry}\n`);
      } else {
        text = `${text.trimEnd()}\n\n## Ambiguity Log\n${entry}\n`;
      }

      writeContractText(filepath, text);

      return {
        contract_id: args.contract_id,
        item_id: itemId,
        layer: target ? target.layer : null,
        item_marked: itemMarked,
        transitioned_to: 'Status: DRAFT / Mode: GATE',
        ambiguity_logged: args.reason
      };
    }

    case 'sdd_get_status': {
      if (!fs.existsSync(CONTRACTS_DIR)) return { total_contracts: 0, contracts: [] };
      const files = listContractFiles();

      const summary = files.map(file => {
        const content = readContractText(path.join(CONTRACTS_DIR, file));
        const statusMatch = content.match(/^#\s*Status:\s*(DRAFT|APPROVED|RESOLVED)\s*$/m);
        const modeMatch = content.match(/^#\s*Mode:\s*(GATE|LOOP)\s*$/m);
        const idMatch = content.match(/^#\s*ID:\s*(\S+)\s*$/m);
        const titleMatch = content.match(/^#\s*CONTRACT:\s*(.+)$/m);

        // Progress comes from the Completion Map when it exists.
        const mapItems = (content.match(/^#\s+[^|\n]+\|[^\n]*\|\s*(?:✅|⏳|❌)\s*$/gm) || []);
        const done = mapItems.filter(line => line.trim().endsWith('✅')).length;
        const map = done > 0 ? parseCompletionMap(content) : null;
        const verified = map ? rowOrigins(idMatch ? idMatch[1] : file.replace(/\.md$/, ''), map.rows).filter(origin => origin === 'verified').length : 0;

        return {
          id: idMatch ? idMatch[1] : file.replace(/\.md$/, ''),
          file,
          title: titleMatch ? titleMatch[1].trim() : file.replace(/\.md$/, ''),
          type: inferContractType(idMatch ? idMatch[1] : file, content, file),
          status: statusMatch ? statusMatch[1] : 'UNKNOWN',
          mode: modeMatch ? modeMatch[1] : 'UNKNOWN',
          progress: { total: mapItems.length, done, verified, declared: done - verified }
        };
      });

      return { total_contracts: summary.length, contracts: summary };
    }

    case 'sdd_get_metrics': {
      // BR-001 / BR-002: `.sdd/metrics.json` is the single source of truth.
      // Without the file the response is an explicit zeroed ledger, never invented numbers.
      const { metrics, source, warning } = readMetrics();
      const { steps_total: total, steps_pass: pass, verified_steps: verified, verified_pass: verifiedPass } = metrics.counters;
      const response = {
        ...metrics,
        source,
        by_origin: {
          verified: { steps: verified, pass: verifiedPass },
          declared: { steps: total - verified, pass: pass - verifiedPass }
        }
      };
      if (warning) response.warning = warning;
      if (fs.existsSync(CONTRACTS_DIR)) {
        response.total_contracts = listContractFiles().length;
      } else {
        response.total_contracts = 0;
      }
      return response;
    }

    case 'sdd_audit_traceability': {
      // BR-005: real coverage. Nothing here is a fixed value. FIX-0005: same
      // corpus and rule as `sdd review`, read from the project's configuration.
      const trace = computeTraceability(PROJECT_ROOT);

      return {
        total_contracts_inspected: trace.contractsInspected,
        total_criteria: trace.summary.criteria,
        covered_criteria: trace.summary.covered,
        specification_coverage_score: trace.summary.coverage,
        orphan_specs: trace.orphanSpecs,
        test_dirs: trace.testDirs,
        corpus_files: trace.corpusFiles,
        source_dirs_configured: trace.sourceDirsConfigured,
        untracked_domain_files: trace.untrackedDomainFiles,
        status: trace.orphanSpecs.length === 0 ? 'PASSED' : 'GAPS_FOUND'
      };
    }

    case 'sdd_generate_dashboard': {
      try {
        const { generateDashboard } = require('./dashboard-gen');
        const result = generateDashboard();
        return result;
      } catch (e) {
        return { error: `Failed to generate dashboard: ${e.message}` };
      }
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
}

// JSON-RPC stdio message processor
function main() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
  });

  rl.on('line', line => {
    if (!line.trim()) return;
    try {
      const request = JSON.parse(line);
      const { id, method, params } = request;

      if (method === 'initialize') {
        // FEAT-0008: attribute usage to the client only if it declares itself.
        try {
          recordDeclaredClient(params && params.clientInfo);
        } catch (error) {
          telemetryWarning = error.message;
        }

        const response = {
          jsonrpc: '2.0',
          id: id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: {
              name: 'sdd-gl-mcp-server',
              version: PACKAGE_VERSION
            }
          }
        };
        process.stdout.write(JSON.stringify(response) + '\n');
      } else if (method === 'tools/list') {
        const response = {
          jsonrpc: '2.0',
          id: id,
          result: { tools: TOOLS }
        };
        process.stdout.write(JSON.stringify(response) + '\n');
      } else if (method === 'tools/call') {
        const result = handleToolCall(params.name, params.arguments || {});
        const response = {
          jsonrpc: '2.0',
          id: id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
          }
        };
        process.stdout.write(JSON.stringify(response) + '\n');
      } else {
        const response = {
          jsonrpc: '2.0',
          id: id,
          error: { code: -32601, message: `Method not found: ${method}` }
        };
        process.stdout.write(JSON.stringify(response) + '\n');
      }
    } catch (err) {
      const errorResponse = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err.message}` }
      };
      process.stdout.write(JSON.stringify(errorResponse) + '\n');
    }
  });
}

module.exports = {
  TOOLS,
  handleToolCall,
  computeNextContractId,
  collectUsedContractIds,
  findContractIds,
  declaredContractType,
  readContractText,
  computeSpecFingerprint,
  computeTraceability,
  APPROVAL_HASH_FORMAT,
  writeContractText,
  reconcileContract,
  computeCriteriaHashes,
  isContractText,
  looksLikeContract,
  parseCompletionMap,
  extractSection,
  rowOrigins,
  readRunEvents
};

if (require.main === module) {
  main();
}
