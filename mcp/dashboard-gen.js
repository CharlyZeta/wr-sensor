#!/usr/bin/env node

/**
 * SDD-GL Living Visual Dashboard Generator
 * Compiles contracts, metrics, layer telemetry, and test results into a standalone HTML dashboard.
 */

const fs = require('fs');
const path = require('path');
const { escapeHtml, escapeData, icon, donut, bars, CSS } = require('./dashboard-ui.js');

// Loaded on demand: server.js requires this module too.
const parseCompletionMap = text => require('./server.js').parseCompletionMap(text);
const rowOrigins = (...args) => require('./server.js').rowOrigins(...args);

function getProjectRoot(customRoot) {
  if (customRoot) return customRoot;
  if (process.env.SDD_PROJECT_ROOT) return process.env.SDD_PROJECT_ROOT;
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'contracts')) || fs.existsSync(path.join(cwd, '.sdd'))) {
    return cwd;
  }
  return path.resolve(__dirname, '..');
}

// Project identity for the dashboard header. Read at render time, never persisted
// in the telemetry ledger (no paths or PII in .sdd/usage.json).
function getProjectIdentity(root) {
  let name = path.basename(root) || 'proyecto';

  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (pkg && pkg.name) name = pkg.name;
  } catch (error) {
    // No package.json: fall back to the directory name.
  }

  let branch = null;
  let remote = null;

  try {
    const { execSync } = require('node:child_process');
    const options = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
    remote = execSync('git config --get remote.origin.url', options).trim() || null;
    branch = execSync('git rev-parse --abbrev-ref HEAD', options).trim() || null;
  } catch (error) {
    // Not a git repository: identity stays local-only.
  }

  if (remote) remote = remote.replace(/\/\/[^@/]*@/, '//').replace(/\.git$/, '');

  return { name, branch, remote };
}

// Groups the bounded session log into a 14-day activity series.
function buildActivitySeries(sessionLog) {
  const days = [];
  const today = new Date();

  for (let offset = 13; offset >= 0; offset -= 1) {
    const day = new Date(today);
    day.setDate(day.getDate() - offset);
    const key = day.toISOString().slice(0, 10);
    days.push({ key, label: key.slice(5), value: 0 });
  }

  const index = new Map(days.map(day => [day.key, day]));
  for (const session of sessionLog || []) {
    if (!session || !session.started_at) continue;
    const key = String(session.started_at).slice(0, 10);
    const bucket = index.get(key);
    if (bucket) bucket.value += Number(session.calls) || 0;
  }

  return days;
}

function generateDashboard(customRoot, options = {}) {
  const PROJECT_ROOT = getProjectRoot(customRoot);

  // Public showcase mode (FEAT-0012 policy): render only the curated examples and
  // never read the private working state (contracts/, .sdd/).
  const publicShowcase = options.publicShowcase === true;

  const CONTRACTS_DIR = publicShowcase
    ? path.join(PROJECT_ROOT, 'examples', 'contracts')
    : path.join(PROJECT_ROOT, 'contracts');
  const DOCS_DIR = path.join(PROJECT_ROOT, 'docs');
  const OUTPUT_FILE = publicShowcase
    ? path.join(DOCS_DIR, 'index.html')
    : path.join(PROJECT_ROOT, '.sdd', 'dashboard.html');
  const METRICS_FILE = path.join(PROJECT_ROOT, '.sdd', 'metrics.json');
  const RUNS_DIR = path.join(PROJECT_ROOT, '.sdd', 'runs');

  if (!fs.existsSync(path.dirname(OUTPUT_FILE))) {
    fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  }

  // 1. Gather all contracts
  let contracts = [];
  if (fs.existsSync(CONTRACTS_DIR)) {
    const files = fs.readdirSync(CONTRACTS_DIR).filter(f => f.endsWith('.md'));
    contracts = files.map(file => {
      const content = fs.readFileSync(path.join(CONTRACTS_DIR, file), 'utf8');
      const titleMatch = content.match(/# CONTRACT:\s*(.+)/);
      const idMatch = content.match(/# ID:\s*(.+)/);
      const statusMatch = content.match(/# Status:\s*(DRAFT|APPROVED|RESOLVED)/);
      const modeMatch = content.match(/# Mode:\s*(GATE|LOOP)/);
      const gateModeMatch = content.match(/# Gate-Mode:\s*(EXPRESS|STRICT)/);
      const intentMatch = content.match(/## Intent\s*([\s\S]*?)(?=## Use Case|$)/);

      // Extract BRs and ACs
      const brMatches = content.match(/BR-\d+/g) || [];
      const uniqueBRs = [...new Set(brMatches)];
      const acMatches = content.match(/AC-\d+/g) || [];
      const uniqueACs = [...new Set(acMatches)];

      // Extract Completion Map items
      const mapMatches = content.match(/^#\s*([^|\n]+)\|\s*([^|\n]+)\|\s*([^|\n]+)\|\s*([^|\n]+)\|\s*(✅|⏳|❌)/gm) || [];
      const mapItems = mapMatches.map(line => {
        const parts = line.replace(/^#\s*/, '').split('|').map(s => s.trim());
        return {
          item: parts[0],
          layer: parts[1],
          testId: parts[2],
          agent: parts[3],
          status: parts[4]
        };
      });

      const id = idMatch ? idMatch[1].trim() : file.replace('.md', '');
      const map = publicShowcase ? null : parseCompletionMap(content.replace(/\r\n/g, '\n'));
      const verifiedItems = map ? rowOrigins(id, map.rows, RUNS_DIR).filter(origin => origin === 'verified').length : 0;

      const totalItems = mapItems.length;
      const passedItems = mapItems.filter(i => i.status === '✅').length;
      const pendingItems = mapItems.filter(i => i.status === '❌').length;
      const inProgressItems = mapItems.filter(i => i.status === '⏳').length;
      const progressPct = totalItems > 0 ? Math.round((passedItems / totalItems) * 100) : (statusMatch && statusMatch[1] === 'RESOLVED' ? 100 : 0);

      return {
        id,
        verifiedItems,
        declaredItems: passedItems - verifiedItems,
        title: titleMatch ? titleMatch[1].trim() : 'Sin Título',
        status: statusMatch ? statusMatch[1].trim() : 'DRAFT',
        mode: modeMatch ? modeMatch[1].trim() : 'GATE',
        gateMode: gateModeMatch ? gateModeMatch[1].trim() : 'STRICT',
        intent: intentMatch ? intentMatch[1].trim().replace(/\n/g, ' ') : '',
        brCount: uniqueBRs.length,
        acCount: uniqueACs.length,
        totalItems,
        passedItems,
        pendingItems,
        inProgressItems,
        progressPct,
        mapItems
      };
    });
  }

  // 2. Quality metrics — only values that exist on disk (FEAT-0008: no fabricated numbers).
  let metrics = {
    verified_steps: 0,
    declared_steps: 0,
    first_pass_quality_rate: null,
    average_retries: null,
    ambiguity_escalation_rate: null,
    layer_success_rates: { functional: null, static: null, security: null, arch: null },
    last_updated: null
  };

  // 2b. Local usage telemetry (FEAT-0008). 100% local: no network, no global aggregation.
  const USAGE_FILE = path.join(PROJECT_ROOT, '.sdd', 'usage.json');
  let usage = {
    totals: { calls: 0, errors: 0 },
    tools: {},
    clients: {},
    sources: { mcp: 0, cli: 0 },
    by_type: { feature: 0, fix: 0, unknown: 0 },
    cli_commands: {},
    sessions: 0,
    session_log: [],
    first_seen: null,
    last_updated: null
  };
  let usageSource = publicShowcase
    ? 'sin datos (dashboard público del showcase)'
    : 'sin datos (no .sdd/usage.json)';

  if (!publicShowcase && fs.existsSync(USAGE_FILE)) {
    try {
      const parsedUsage = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
      if (parsedUsage && parsedUsage.schema_version === 1) {
        usage = {
          totals: { calls: 0, errors: 0, ...(parsedUsage.totals || {}) },
          tools: { ...(parsedUsage.tools || {}) },
          clients: { ...(parsedUsage.clients || {}) },
          sources: { mcp: 0, cli: 0, ...(parsedUsage.sources || {}) },
          by_type: { feature: 0, fix: 0, unknown: 0, ...(parsedUsage.by_type || {}) },
          cli_commands: { ...(parsedUsage.cli_commands || {}) },
          sessions: parsedUsage.sessions || 0,
          session_log: Array.isArray(parsedUsage.session_log) ? parsedUsage.session_log : [],
          first_seen: parsedUsage.first_seen || null,
          last_updated: parsedUsage.last_updated || null
        };
        usageSource = '.sdd/usage.json';
      } else {
        usageSource = 'sin datos (usage.json con esquema distinto)';
      }
    } catch (error) {
      usageSource = `sin datos (usage.json ilegible: ${error.message})`;
    }
  }

  const hasUsage = usageSource === '.sdd/usage.json' && usage.totals.calls > 0;

  // FEAT-0016: `.sdd/metrics.json` is the single source of truth for quality metrics.
  let metricsSource = publicShowcase
    ? 'sin datos (dashboard público del showcase)'
    : 'sin datos (no .sdd/metrics.json)';
  if (!publicShowcase && fs.existsSync(METRICS_FILE)) {
    try {
      const ledger = JSON.parse(fs.readFileSync(METRICS_FILE, 'utf8'));
      if (ledger && ledger.schema_version === 1) {
        metricsSource = '.sdd/metrics.json';
        // FEAT-0041 BR-003: only verified steps say something about quality.
        const counters = ledger.counters || {};
        metrics.verified_steps = Number(counters.verified_steps) || 0;
        metrics.declared_steps = Math.max(0, (Number(counters.steps_total) || 0) - metrics.verified_steps);
        metrics.first_pass_quality_rate = metrics.verified_steps > 0 ? ledger.first_pass_quality_rate : null;
        metrics.average_retries = ledger.average_retries;
        metrics.ambiguity_escalation_rate = ledger.ambiguity_escalation_rate;
        metrics.layer_success_rates = ledger.layer_success_rates || metrics.layer_success_rates;
        metrics.last_updated = ledger.last_updated;
      } else {
        metricsSource = 'sin datos (ledger con esquema distinto)';
      }
    } catch (error) {
      metricsSource = `sin datos (ledger ilegible: ${error.message})`;
    }
  }

  // With no recorded telemetry the panel must say "sin datos" instead of 0% (no invented numbers).
  const metricsHasData = metricsSource === '.sdd/metrics.json' && Boolean(metrics.last_updated);

  // FIX-0014 BR-001: the template below only sees escaped data. Anything read from the
  // project and used in the page must go through here.
  contracts = escapeData(contracts);
  usage = escapeData(usage);
  metrics = escapeData(metrics);
  usageSource = escapeHtml(usageSource);
  metricsSource = escapeHtml(metricsSource);

  const resolvedCount = contracts.filter(c => c.status === 'RESOLVED').length;
  const inProgressCount = contracts.filter(c => c.status === 'APPROVED').length;
  const draftCount = contracts.filter(c => c.status === 'DRAFT').length;

  // Derived from real on-disk contracts (not constants).
  const featCount = contracts.filter(c => c.id.startsWith('FEAT')).length;
  const fixCount = contracts.filter(c => c.id.startsWith('FIX')).length;
  const strictCount = contracts.filter(c => c.gateMode === 'STRICT').length;
  const expressCount = contracts.filter(c => c.gateMode === 'EXPRESS').length;
  const share = (part, total) => (total > 0 ? Math.round((part / total) * 100) : 0);

  let toolCount = null;
  try {
    toolCount = require('./server.js').TOOLS.length;
  } catch (error) {
    toolCount = null; // reported as "sin datos" below instead of a hardcoded number
  }

  const toolEntries = Object.entries(usage.tools).sort((a, b) => b[1] - a[1]);
  const clientEntries = Object.entries(usage.clients).sort((a, b) => b[1] - a[1]);
  const layerEntries = Object.entries(metrics.layer_success_rates);
  const formatRate = value => (value === null || value === undefined ? '—' : `${value}%`);
  const formatLayerRate = value => (metricsHasData ? formatRate(value) : '—');

  // Per-project usage view: identity, activity trend and session averages.
  const identity = escapeData(getProjectIdentity(PROJECT_ROOT));
  const projectVersion = (() => {
    try {
      return escapeHtml(JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8')).version || '0.0.0');
    } catch (error) {
      return '0.0.0';
    }
  })();
  const activity = buildActivitySeries(usage.session_log);
  const activityMax = Math.max(1, ...activity.map(day => day.value));
  // Sessions are opened by MCP clients, so the average uses MCP calls only.
  const sessionCalls = usage.sources.mcp !== undefined ? usage.sources.mcp : usage.totals.calls;
  const callsPerSession = usage.sessions > 0 ? Math.round((sessionCalls / usage.sessions) * 10) / 10 : 0;
  const lastActivity = usage.last_updated ? String(usage.last_updated).slice(0, 16).replace('T', ' ') : null;

  // Origin (MCP client vs CLI) and work type (feature/fix) totals.
  const totalCalls = usage.totals.calls || 0;
  const attributedCalls = (usage.sources.mcp || 0) + (usage.sources.cli || 0);
  const attributedTypes = (usage.by_type.feature || 0) + (usage.by_type.fix || 0) + (usage.by_type.unknown || 0);
  const sourceShares = {
    mcp: share(usage.sources.mcp || 0, attributedCalls),
    cli: share(usage.sources.cli || 0, attributedCalls)
  };
  const typeShares = {
    feature: share(usage.by_type.feature || 0, attributedTypes),
    fix: share(usage.by_type.fix || 0, attributedTypes),
    unknown: share(usage.by_type.unknown || 0, attributedTypes)
  };
  const unattributedCalls = Math.max(0, totalCalls - attributedCalls);
  const cliEntries = Object.entries(usage.cli_commands || {}).sort((a, b) => b[1] - a[1]);

  // Pending work declared by the contracts themselves.
  const pendingContracts = contracts
    .filter(contract => contract.status !== 'RESOLVED')
    .sort((a, b) => (b.pendingItems + b.inProgressItems) - (a.pendingItems + a.inProgressItems));
  const totalPendingItems = pendingContracts.reduce((sum, contract) => sum + contract.pendingItems, 0);
  const totalInProgress = pendingContracts.reduce((sum, contract) => sum + contract.inProgressItems, 0);
  const totalOpen = contracts.reduce((sum, contract) => sum + contract.pendingItems + contract.inProgressItems, 0);

  const LAYER_LABELS = ['Funcional (Tests)', 'Estático (Tipos/Lint)', 'Seguridad (SAST)', 'Arquitectura (Guard)'];
  const layersChart = donut(layerEntries.map(([name, value], index) => [LAYER_LABELS[index] || name, value]), {
    colors: ['#06B6D4', '#10B981', '#F59E0B', '#8B5CF6'],
    legend: true
  });

  const lastUpdated = new Date().toISOString().replace('T', ' ').substring(0, 19) + ' UTC';

  // 3. Build HTML Output
  const htmlContent = `<!DOCTYPE html>
<html lang="es" class="dark">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>SDD-GL — Living Visual Dashboard & Telemetry</title>
  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>⚡</text></svg>">
  <style>
${CSS}
  </style>
</head>
<body class="min-h-screen flex flex-col custom-scrollbar">

  <!-- TOP NAVIGATION HEADER -->
  <header class="border-b border-sddBorder/80 bg-sddDark/80 backdrop-blur sticky top-0 z-50 px-6 py-4">
    <div class="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
      <div class="flex items-center space-x-3">
        <div class="w-9 h-9 rounded-lg bg-gradient-to-br flex items-center justify-center font-black text-black text-xl shadow-lg">
          ⚡
        </div>
        <div>
          <h1 class="text-xl font-bold tracking-tight text-white flex items-center gap-2">
            SDD-GL <span class="text-xs px-2 py-0.5 rounded-full bg-sddCyan/10 text-sddCyan border border-sddCyan/30 font-mono">v${projectVersion} Live</span>
          </h1>
          <p class="text-xs text-gray-400">Spec-Driven Development · Gate / Loop & AC/DC Telemetry</p>
          <p class="text-[11px] text-gray-500 mt-0.5">
            Proyecto: <span class="text-gray-300 font-medium">${identity.name}</span>
            ${identity.branch ? `· rama <span class="text-gray-300 font-mono">${identity.branch}</span>` : ''}
            ${identity.remote ? `· <span class="text-gray-400 font-mono">${identity.remote}</span>` : ''}
          </p>
        </div>
      </div>

      <div class="flex items-center space-x-4">
        <div class="flex items-center text-xs text-gray-400 bg-sddCard/80 px-3 py-1.5 rounded-md border border-sddBorder">
          <span class="w-2 h-2 rounded-full bg-sddEmerald animate-pulse mr-2"></span>
          Última actualización: <span class="text-gray-200 font-mono ml-1.5">${lastUpdated}</span>
        </div>
        <a href="https://github.com/CharlyZeta/SDD-GL" target="_blank" class="flex items-center gap-1.5 px-3 py-1.5 bg-gray-800 hover:bg-gray-700 text-xs text-white rounded-md transition font-medium border border-gray-700">
          ${icon('github', 'w-4 h-4')} GitHub
        </a>
      </div>
    </div>
  </header>

  <!-- MAIN CONTENT CONTAINER -->
  <main class="max-w-7xl mx-auto px-6 py-8 flex-1 w-full space-y-8">

    ${publicShowcase ? `
    <!-- SHOWCASE SAMPLE: real capture of a project in use (public page only) -->
    <section class="glass-card p-6 rounded-xl space-y-4 border border-sddCyan/20">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 class="text-lg font-bold text-white flex items-center gap-2">
            ${icon('image', 'w-5 h-5 text-sddCyan')} Así se ve con un proyecto en uso
          </h2>
          <p class="text-xs text-gray-400">Captura real de un proyecto de ejemplo conducido por el Loop: 97.1% FPQR, 72 invocaciones del MCP en 2 sesiones de cliente.</p>
        </div>
        <span class="text-[10px] px-2.5 py-1 rounded bg-sddAmber/20 text-sddAmber border border-sddAmber/30 font-semibold">proyecto de ejemplo</span>
      </div>
      <img src="assets/dashboard-sample.png" alt="Dashboard con métricas reales de un proyecto de ejemplo" class="w-full rounded-lg border border-sddBorder">
      <p class="text-[11px] text-gray-500">Esta página pública es el showcase del framework: no lee los <code>contracts/</code> ni el <code>.sdd/</code> privados, por eso las métricas de abajo aparecen como <strong>sin datos</strong>. En tu propio proyecto se llenan solas al usar el servidor MCP.</p>
    </section>
    ` : ''}

    <!-- HERO KPI STAT CARDS -->
    <section class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      
      <!-- KPI 1 -->
      <div class="glass-card p-5 rounded-xl">
        <div class="flex items-center justify-between text-gray-400 mb-2">
          <span class="text-xs font-semibold uppercase tracking-wider">First-Pass Quality (FPQR)</span>
          ${icon('target', 'w-5 h-5 text-sddCyan')}
        </div>
        <div class="text-3xl font-extrabold text-white neon-text-cyan">${metricsHasData && metrics.first_pass_quality_rate !== null ? `${metrics.first_pass_quality_rate}%` : 'sin datos'}</div>
        <p class="text-xs text-gray-400 mt-2 flex items-center">
          <span class="text-sddEmerald font-medium mr-1">Fuente:</span> ${metricsSource}
        </p>
        ${metricsHasData ? `<p class="text-xs text-gray-400 mt-1">Solo pasos verificados: ${metrics.verified_steps} · declarados: ${metrics.declared_steps}</p>` : ''}
      </div>

      <!-- KPI 2 -->
      <div class="glass-card p-5 rounded-xl">
        <div class="flex items-center justify-between text-gray-400 mb-2">
          <span class="text-xs font-semibold uppercase tracking-wider">Pruebas en las 4 Capas</span>
          ${icon('shield-check', 'w-5 h-5 text-sddEmerald')}
        </div>
        <div class="text-3xl font-extrabold text-white neon-text-emerald">${metricsHasData ? layerEntries.map(([, value]) => formatRate(value)).join(' · ') : 'sin datos'}</div>
        <p class="text-xs text-gray-400 mt-2">
          ${metricsHasData ? `Funcional · Estático · Seguridad · Arquitectura (incluye ${metrics.declared_steps} pasos declarados)` : 'El ledger de calidad todavía no registró pasos.'}
        </p>
      </div>

      <!-- KPI 3 -->
      <div class="glass-card p-5 rounded-xl">
        <div class="flex items-center justify-between text-gray-400 mb-2">
          <span class="text-xs font-semibold uppercase tracking-wider">Tasa de Autorreparación (Solve)</span>
          ${icon('wrench', 'w-5 h-5 text-sddAmber')}
        </div>
        <div class="text-3xl font-extrabold text-white">${metricsHasData ? metrics.average_retries : 'sin datos'}</div>
        <p class="text-xs text-gray-400 mt-2">
          Promedio de reintentos por contract${metricsHasData ? '' : ' (sin telemetría registrada)'}
        </p>
      </div>

      <!-- KPI 4 -->
      <div class="glass-card p-5 rounded-xl">
        <div class="flex items-center justify-between text-gray-400 mb-2">
          <span class="text-xs font-semibold uppercase tracking-wider">Contratos Registrados</span>
          ${icon('file-text', 'w-5 h-5 text-sddPurple')}
        </div>
        <div class="text-3xl font-extrabold text-white">${contracts.length}</div>
        <p class="text-xs text-gray-400 mt-2">
          <span class="text-sddEmerald font-semibold">${resolvedCount} Resueltos</span> · ${inProgressCount} Loop · ${draftCount} Gate
        </p>
      </div>
    </section>

    <!-- INTERACTIVE CHARTS & LAYER MATRIX -->
    <section class="grid grid-cols-1 lg:grid-cols-3 gap-6">
      
      <!-- CHART: LAYER VERIFICATION PASS RATES -->
      <div class="glass-card p-6 rounded-xl flex flex-col">
        <h3 class="text-sm font-semibold uppercase text-gray-300 mb-4 flex items-center gap-2">
          ${icon('layers', 'w-4 h-4 text-sddCyan')} Matriz AC/DC de 4 Capas
        </h3>
        <div class="flex-1 flex items-center justify-center min-h-[200px]">
          ${layersChart}
        </div>
        <div class="grid grid-cols-2 gap-2 mt-4 text-xs text-gray-400 pt-3 border-t border-sddBorder">
          <div>🧪 Funcional: <span class="text-white font-mono font-bold">${formatLayerRate(metrics.layer_success_rates.functional)}</span></div>
          <div>🔍 Estático/Tipos: <span class="text-white font-mono font-bold">${formatLayerRate(metrics.layer_success_rates.static)}</span></div>
          <div>🛡️ Seguridad SAST: <span class="text-white font-mono font-bold">${formatLayerRate(metrics.layer_success_rates.security)}</span></div>
          <div>🏛️ Arquitectura: <span class="text-white font-mono font-bold">${formatLayerRate(metrics.layer_success_rates.arch)}</span></div>
        </div>
      </div>

      <!-- CHART: LOCAL USAGE BY TOOL -->
      <div class="glass-card p-6 rounded-xl flex flex-col">
        <h3 class="text-sm font-semibold uppercase text-gray-300 mb-4 flex items-center gap-2">
          ${icon('trending-up', 'w-4 h-4 text-sddEmerald')} Uso local: invocaciones por herramienta
        </h3>
        <div class="flex-1 flex items-center justify-center min-h-[200px]">
          ${hasUsage ? bars(toolEntries, '#10B981') : '<p class="text-xs text-gray-500 text-center">sin datos</p>'}
        </div>
        <div class="text-xs text-gray-400 mt-4 pt-3 border-t border-sddBorder text-center">
          ${hasUsage ? `${usage.totals.calls} invocaciones · ${usage.sessions} sesiones · fuente ${usageSource}` : usageSource}
        </div>
      </div>

      <!-- STATE MACHINE & MCP INTERCONNECTIVITY -->
      <div class="glass-card p-6 rounded-xl flex flex-col justify-between">
        <div>
          <h3 class="text-sm font-semibold uppercase text-gray-300 mb-3 flex items-center gap-2">
            ${icon('cpu', 'w-4 h-4 text-sddAmber')} Ecosistema Universal MCP
          </h3>
          <p class="text-xs text-gray-400 mb-4">
            El servidor JSON-RPC stdio expone ${toolCount === null ? 'un número no disponible (sin datos)' : `${toolCount} herramientas`} universales, consumidas por cualquier cliente MCP.
          </p>
          <div class="space-y-2 text-xs font-mono">
            <div class="flex items-center justify-between p-2 rounded bg-black/40 border border-sddBorder">
              <span class="text-sddCyan">sdd_create_contract</span>
              <span class="text-gray-400 text-[10px]">Gate Inception</span>
            </div>
            <div class="flex items-center justify-between p-2 rounded bg-black/40 border border-sddBorder">
              <span class="text-sddCyan">sdd_validate_gate</span>
              <span class="text-gray-400 text-[10px]">Consistency Check</span>
            </div>
            <div class="flex items-center justify-between p-2 rounded bg-black/40 border border-sddBorder">
              <span class="text-sddEmerald">sdd_step_loop</span>
              <span class="text-gray-400 text-[10px]">AC/DC Execution</span>
            </div>
            <div class="flex items-center justify-between p-2 rounded bg-black/40 border border-sddBorder">
              <span class="text-sddAmber">sdd_log_ambiguity</span>
              <span class="text-gray-400 text-[10px]">Human Escalation</span>
            </div>
            <div class="flex items-center justify-between p-2 rounded bg-black/40 border border-sddBorder">
              <span class="text-sddPurple">sdd_get_metrics</span>
              <span class="text-gray-400 text-[10px]">Live Telemetry</span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- TEMPORAL ROADMAP: PAST, PRESENT & FUTURE -->
    <section class="glass-card p-6 rounded-xl space-y-6">
      <div class="flex items-center justify-between">
        <h3 class="text-base font-bold text-white flex items-center gap-2">
          ${icon('clock', 'w-5 h-5 text-sddCyan')} Línea de Vida del Framework: Pasado, Presente y Futuro
        </h3>
        <span class="text-xs px-2.5 py-1 rounded bg-sddCard border border-sddBorder text-gray-300">Hoja de Ruta Interactiva</span>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
        
        <!-- PAST -->
        <div class="p-4 rounded-lg bg-black/30 border border-sddBorder space-y-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold text-gray-400 uppercase tracking-wider">Pasado (v0.1 → v0.3)</span>
            <span class="text-xs px-2 py-0.5 rounded bg-gray-800 text-gray-300">Entregado</span>
          </div>
          <ul class="text-xs text-gray-300 space-y-2">
            <li class="flex items-start gap-1.5">
              <span class="text-sddEmerald font-bold">✓</span> Máquina de estados Gate/Loop y Completion Map.
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-sddEmerald font-bold">✓</span> Soporte nativo para Google Antigravity CLI e IDE.
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-sddEmerald font-bold">✓</span> Gobernanza Adaptativa (GATE-EXPRESS vs STRICT).
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-sddEmerald font-bold">✓</span> Presets para Spring Boot, FastAPI y TypeScript.
            </li>
          </ul>
        </div>

        <!-- PRESENT -->
        <div class="p-4 rounded-lg bg-sddCyan/5 border border-sddCyan/30 space-y-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold text-sddCyan uppercase tracking-wider">Presente (v${projectVersion} Actual)</span>
            <span class="text-xs px-2 py-0.5 rounded bg-sddCyan/20 text-sddCyan font-semibold">En Producción</span>
          </div>
          <ul class="text-xs text-gray-200 space-y-2">
            <li class="flex items-start gap-1.5">
              <span class="text-sddCyan font-bold">⚡</span> Verificación en 4 Capas (Capa AC/DC).
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-sddCyan font-bold">⚡</span> Agente Solve de autorreparación (≤ 3 reintentos).
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-sddCyan font-bold">⚡</span> Servidor MCP ejecutable estándar en Node.js.
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-sddCyan font-bold">⚡</span> Living Visual Dashboard en GitHub Pages.
            </li>
          </ul>
        </div>

        <!-- FUTURE -->
        <div class="p-4 rounded-lg bg-sddPurple/5 border border-sddPurple/30 space-y-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold text-sddPurple uppercase tracking-wider">Futuro (v0.5.0 Próxima)</span>
            <span class="text-xs px-2 py-0.5 rounded bg-sddPurple/20 text-sddPurple font-semibold">Roadmap</span>
          </div>
          <ul class="text-xs text-gray-300 space-y-2">
            <li class="flex items-start gap-1.5">
              <span class="text-sddPurple font-bold">○</span> GitHub Actions CI/CD Workflow (sdd-verify-action).
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-sddPurple font-bold">○</span> CLI sdd-review para heatmaps de cobertura entre contratos.
            </li>
            <li class="flex items-start gap-1.5">
              <span class="text-sddPurple font-bold">○</span> Modelado de dependencias entre especificaciones (depends_on).
            </li>
          </ul>
        </div>
      </div>
    </section>

    <!-- LOCAL MCP USAGE: 100% local, no global aggregation -->
    <section class="glass-card p-6 rounded-xl space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 class="text-base font-bold text-white flex items-center gap-2">
            ${icon('activity', 'w-5 h-5 text-sddCyan')} Uso local del MCP — ${identity.name}
          </h3>
          <p class="text-xs text-gray-400">Invocaciones reales registradas en <code>.sdd/usage.json</code>. Sin agregación global ni llamadas de red: este HTML es tuyo y podés publicarlo como métrica de uso de la metodología.</p>
        </div>
        <div class="flex items-center gap-2 text-[10px] text-gray-400 bg-black/40 px-3 py-1.5 rounded border border-sddBorder">
          <span class="w-2 h-2 rounded-full ${hasUsage ? 'bg-sddEmerald' : 'bg-gray-600'}"></span>
          <span>Fuente: ${usageSource}</span>
        </div>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div class="p-3 rounded-lg bg-black/30 border border-sddBorder">
          <div class="text-[10px] uppercase tracking-wider text-gray-500">Sesiones MCP</div>
          <div class="text-xl font-bold text-white">${hasUsage ? usage.sessions : '—'}</div>
        </div>
        <div class="p-3 rounded-lg bg-black/30 border border-sddBorder">
          <div class="text-[10px] uppercase tracking-wider text-gray-500">Invocaciones</div>
          <div class="text-xl font-bold text-white">${hasUsage ? usage.totals.calls : '—'}</div>
        </div>
        <div class="p-3 rounded-lg bg-black/30 border border-sddBorder">
          <div class="text-[10px] uppercase tracking-wider text-gray-500">Por sesión</div>
          <div class="text-xl font-bold text-white">${hasUsage && usage.sessions > 0 ? callsPerSession : '—'}</div>
        </div>
        <div class="p-3 rounded-lg bg-black/30 border border-sddBorder">
          <div class="text-[10px] uppercase tracking-wider text-gray-500">Última actividad</div>
          <div class="text-sm font-mono text-gray-200 mt-1">${lastActivity || 'sin datos'}</div>
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div class="p-4 rounded-lg bg-black/30 border border-sddBorder space-y-3">
          <h4 class="text-xs font-bold uppercase text-gray-300 flex items-center gap-1.5">
            ${icon('plug', 'w-4 h-4 text-sddCyan')} Origen del uso
          </h4>
          <div class="flex justify-between text-xs text-gray-400">
            <span>MCP · ${usage.sources.mcp} llamadas</span>
            <span>CLI · ${usage.sources.cli} llamadas</span>
          </div>
          <div class="w-full bg-gray-800 rounded-full h-2 flex overflow-hidden">
            <div class="bg-sddCyan h-2" style="width: ${sourceShares.mcp}%"></div>
            <div class="bg-sddPurple h-2" style="width: ${sourceShares.cli}%"></div>
          </div>
          <div class="text-[11px] text-gray-500">MCP ${sourceShares.mcp}% · CLI ${sourceShares.cli}%${unattributedCalls > 0 ? ` · ${unattributedCalls} llamada(s) previas sin origen registrado` : ''}</div>
          ${cliEntries.length > 0
            ? `<div class="text-[11px] text-gray-500 font-mono">${cliEntries.map(([cmd, count]) => `${cmd}:${count}`).join(' · ')}</div>`
            : ''}
        </div>

        <div class="p-4 rounded-lg bg-black/30 border border-sddBorder space-y-3">
          <h4 class="text-xs font-bold uppercase text-gray-300 flex items-center gap-1.5">
            ${icon('split', 'w-4 h-4 text-sddEmerald')} Tipo de trabajo
          </h4>
          <div class="flex justify-between text-xs text-gray-400">
            <span>FEAT · ${usage.by_type.feature}</span>
            <span>FIX · ${usage.by_type.fix}</span>
            <span>sin atribuir · ${usage.by_type.unknown}</span>
          </div>
          <div class="w-full bg-gray-800 rounded-full h-2 flex overflow-hidden">
            <div class="bg-sddCyan h-2" style="width: ${typeShares.feature}%"></div>
            <div class="bg-sddAmber h-2" style="width: ${typeShares.fix}%"></div>
            <div class="bg-gray-600 h-2" style="width: ${typeShares.unknown}%"></div>
          </div>
          <div class="text-[11px] text-gray-500">Las llamadas se atribuyen al tipo del contrato que estaban resolviendo.</div>
        </div>
      </div>

      <div class="p-4 rounded-lg bg-black/30 border border-sddBorder">
        <div class="flex items-center justify-between mb-3">
          <h4 class="text-xs font-bold uppercase text-gray-300 flex items-center gap-1.5">
            ${icon('bar-chart', 'w-4 h-4 text-sddEmerald')} Actividad de los últimos 14 días
          </h4>
          <span class="text-[10px] text-gray-500 font-mono">invocaciones por día</span>
        </div>
        <div class="flex items-end gap-1 h-16">
          ${activity.map(day => {
            const height = day.value === 0 ? 2 : Math.max(6, Math.round((day.value / activityMax) * 60));
            return `<div class="flex-1 flex flex-col items-center justify-end" title="${day.key}: ${day.value}">
              <div class="w-full rounded-t ${day.value === 0 ? 'bg-gray-700' : 'bg-sddEmerald/70'}" style="height:${height}px"></div>
              <span class="text-[8px] text-gray-600 mt-1">${day.label}</span>
            </div>`;
          }).join('')}
        </div>
        ${hasUsage ? '' : '<p class="text-xs text-gray-500 text-center mt-2">sin datos</p>'}
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        <!-- CHART: DECLARED CLIENTS -->
        <div class="p-4 rounded-lg bg-black/30 border border-sddBorder flex flex-col justify-between">
          <div class="flex items-center justify-between mb-3">
            <h4 class="text-xs font-bold uppercase text-gray-300 flex items-center gap-1.5">
              ${icon('bot', 'w-4 h-4 text-sddCyan')} Clientes declarados
            </h4>
            <span class="text-[10px] font-mono text-sddCyan">${hasUsage ? `${usage.totals.calls} llamadas` : 'sin datos'}</span>
          </div>
          <div class="min-h-[180px] flex items-center justify-center">
            ${clientEntries.length > 0 ? donut(clientEntries) : '<p class="text-xs text-gray-500 text-center">sin datos</p>'}
          </div>
          <div class="grid grid-cols-2 gap-2 text-[11px] text-gray-400 pt-3 border-t border-sddBorder mt-3">
            ${clientEntries.length > 0
              ? clientEntries.map(([name, count]) => `<div>${name}: <strong class="text-white">${count}</strong></div>`).join('')
              : '<div class="col-span-2">Ningún cliente se identificó (`clientInfo` autodeclarado).</div>'}
          </div>
        </div>

        <!-- WORKLOAD RATIOS & GATE MODES -->
        <div class="p-4 rounded-lg bg-black/30 border border-sddBorder flex flex-col justify-between space-y-4">
          <h4 class="text-xs font-bold uppercase text-gray-300 flex items-center gap-1.5">
            ${icon('pie-chart', 'w-4 h-4 text-sddEmerald')} Distribución de Carga y Modos
          </h4>
          
          <div class="space-y-3">
            <div>
              <div class="flex justify-between text-xs mb-1">
                <span class="text-gray-400">Features vs. Fixes</span>
                <span class="font-mono text-sddCyan">${share(featCount, contracts.length)}% FEAT / ${share(fixCount, contracts.length)}% FIX</span>
              </div>
              <div class="w-full bg-gray-800 rounded-full h-2 flex overflow-hidden">
                <div class="bg-sddCyan h-2" style="width: ${share(featCount, contracts.length)}%"></div>
                <div class="bg-sddAmber h-2" style="width: ${share(fixCount, contracts.length)}%"></div>
              </div>
            </div>

            <div>
              <div class="flex justify-between text-xs mb-1">
                <span class="text-gray-400">Modos de Gobernanza</span>
                <span class="font-mono text-sddEmerald">${share(strictCount, contracts.length)}% STRICT / ${share(expressCount, contracts.length)}% EXPRESS</span>
              </div>
              <div class="w-full bg-gray-800 rounded-full h-2 flex overflow-hidden">
                <div class="bg-sddEmerald h-2" style="width: ${share(strictCount, contracts.length)}%"></div>
                <div class="bg-sddPurple h-2" style="width: ${share(expressCount, contracts.length)}%"></div>
              </div>
            </div>

            <div class="p-3 rounded bg-sddCard/60 border border-sddBorder text-xs text-gray-300 space-y-1">
              <div class="flex justify-between">
                <span class="text-gray-400">Reintentos promedio por contract:</span>
                <strong class="text-sddEmerald">${metricsHasData ? metrics.average_retries : 'sin datos'}</strong>
              </div>
              <div class="flex justify-between">
                <span class="text-gray-400">Escalados a Gate por Ambigüedad:</span>
                <strong class="text-sddAmber">${metricsHasData ? `${metrics.ambiguity_escalation_rate}%` : 'sin datos'}</strong>
              </div>
            </div>
          </div>

          <div class="text-[10px] text-gray-500 text-center">
            Contratos contados desde <code>contracts/</code>; calidad desde <code>.sdd/metrics.json</code>
          </div>
        </div>

        <!-- CHART: MCP TOOL TRAFFIC -->
        <div class="p-4 rounded-lg bg-black/30 border border-sddBorder flex flex-col justify-between">
          <div class="flex items-center justify-between mb-3">
            <h4 class="text-xs font-bold uppercase text-gray-300 flex items-center gap-1.5">
              ${icon('bar-chart-2', 'w-4 h-4 text-sddPurple')} Invocaciones por Herramienta MCP
            </h4>
            <span class="text-[10px] font-mono text-sddPurple">${hasUsage ? `${usage.totals.errors} errores` : 'sin datos'}</span>
          </div>
          <div class="min-h-[180px] flex items-center justify-center">
            ${toolEntries.length > 0 ? bars(toolEntries, '#8B5CF6') : '<p class="text-xs text-gray-500 text-center">sin datos</p>'}
          </div>
          <div class="text-[10px] text-gray-500 pt-2 border-t border-sddBorder text-center">
            ${toolEntries.length > 0 ? `Más usada: ${toolEntries[0][0]} (${toolEntries[0][1]} llamadas)` : 'Todavía no hay invocaciones registradas'}
          </div>
        </div>

      </div>
    </section>

    <!-- PENDING WORK DECLARED BY THE CONTRACTS -->
    <section class="glass-card p-6 rounded-xl space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 class="text-base font-bold text-white flex items-center gap-2">
            ${icon('list-checks', 'w-5 h-5 text-sddAmber')} Trabajo pendiente
          </h3>
          <p class="text-xs text-gray-400">Contratos que no están RESOLVED y sus ítems abiertos en el Completion Map</p>
        </div>
        <span class="text-[11px] px-2.5 py-1 rounded bg-sddAmber/20 text-sddAmber border border-sddAmber/30 font-semibold">
          ${pendingContracts.length} contrato(s) · ${totalOpen} ítem(s) abiertos${totalInProgress > 0 ? ` · ${totalInProgress} en curso` : ''}
        </span>
      </div>

      ${pendingContracts.length === 0
        ? `<p class="text-sm text-gray-400">Sin pendientes: los ${contracts.length} contrato(s) están RESOLVED.</p>`
        : `<div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            ${pendingContracts.map(contract => `
              <div class="p-4 rounded-lg bg-black/40 border border-sddBorder space-y-3">
                <div class="flex items-center justify-between">
                  <span class="text-xs font-mono font-bold ${contract.id.startsWith('FEAT') ? 'text-sddCyan' : 'text-sddAmber'}">${contract.id}</span>
                  <span class="text-[10px] px-2 py-0.5 rounded-full font-bold ${
                    contract.status === 'APPROVED' ? 'bg-sddAmber/20 text-sddAmber border border-sddAmber/30' : 'bg-gray-700 text-gray-300'
                  }">${contract.status}</span>
                </div>
                <h4 class="text-sm font-semibold text-white line-clamp-2">${contract.title}</h4>
                <div class="flex items-center justify-between text-[11px] text-gray-400">
                  <span>${contract.pendingItems} pendiente(s)${contract.inProgressItems > 0 ? ` · ${contract.inProgressItems} en curso` : ''}</span>
                  <span class="font-mono">${contract.progressPct}%</span>
                </div>
                <div class="w-full bg-gray-800 rounded-full h-1.5 overflow-hidden">
                  <div class="bg-gradient-to-r h-1.5 rounded-full" style="width: ${contract.progressPct}%"></div>
                </div>
                <div class="text-[10px] text-gray-500 font-mono">
                  ${contract.status === 'DRAFT' ? `sdd validate ${contract.id}` : `sdd loop ${contract.id}`}
                </div>
              </div>
            `).join('')}
          </div>`}
    </section>

    <!-- INTERACTIVE CONTRACT EXPLORER -->
    <section class="glass-card p-6 rounded-xl space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 class="text-base font-bold text-white flex items-center gap-2">
            ${icon('terminal', 'w-5 h-5 text-sddEmerald')} Explorador de Contratos de Especificación
          </h3>
          <p class="text-xs text-gray-400">Inspección de contratos, reglas de negocio y Completion Maps en disco</p>
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        ${contracts.map(c => `
          <div class="p-4 rounded-lg bg-black/40 border border-sddBorder hover:border-sddCyan/50 transition space-y-3 flex flex-col justify-between">
            <div>
              <div class="flex items-center justify-between mb-2">
                <span class="text-xs font-mono font-bold ${c.id.startsWith('FEAT') ? 'text-sddCyan' : 'text-sddAmber'}">${c.id}</span>
                <span class="text-[10px] px-2 py-0.5 rounded-full font-bold ${
                  c.status === 'RESOLVED' ? 'bg-sddEmerald/20 text-sddEmerald border border-sddEmerald/30' :
                  c.status === 'APPROVED' ? 'bg-sddAmber/20 text-sddAmber border border-sddAmber/30' :
                  'bg-gray-700 text-gray-300'
                }">
                  ${c.status}
                </span>
              </div>
              <h4 class="text-sm font-semibold text-white line-clamp-1">${c.title}</h4>
              <p class="text-xs text-gray-400 mt-1 line-clamp-2">${c.intent || 'Especificación formal del contrato.'}</p>
            </div>

            <div class="pt-3 border-t border-sddBorder/60 space-y-2">
              <div class="flex items-center justify-between text-xs text-gray-400">
                <span>Modo: <strong class="text-gray-200">${c.gateMode}</strong></span>
                <span>Verificados: <strong class="text-gray-200">${c.verifiedItems}</strong> · declarados: <strong class="text-gray-200">${c.declaredItems}</strong></span>
                <span>BR: <strong class="text-gray-200">${c.brCount}</strong> | AC: <strong class="text-gray-200">${c.acCount}</strong></span>
              </div>
              <div>
                <div class="flex justify-between text-[10px] text-gray-400 mb-1">
                  <span>Progreso Completion Map</span>
                  <span class="font-mono font-bold text-sddEmerald">${c.progressPct}%</span>
                </div>
                <div class="w-full bg-gray-800 rounded-full h-1.5 overflow-hidden">
                  <div class="bg-gradient-to-r h-1.5 rounded-full" style="width: ${c.progressPct}%"></div>
                </div>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    </section>

  </main>

  <!-- FOOTER -->
  <footer class="border-t border-sddBorder bg-sddDark/90 py-6 text-center text-xs text-gray-500">
    <div class="max-w-7xl mx-auto px-6 flex flex-wrap items-center justify-between gap-4">
      <div>
        <strong>SDD-GL</strong> — Spec-Driven Development: Gate / Loop Framework &copy; 2026 Gerardo Maidana. Licencia MIT.
      </div>
      <div class="flex space-x-4">
        <a href="https://github.com/CharlyZeta/SDD-GL" class="hover:text-gray-300">GitHub</a>
      </div>
    </div>
  </footer>

</body>
</html>
`;

  const outputPath = OUTPUT_FILE;
  fs.writeFileSync(outputPath, htmlContent, 'utf8');
  return {
    success: true,
    path: outputPath,
    scope: publicShowcase ? 'public-showcase' : 'local',
    total_contracts: contracts.length,
    resolved_count: resolvedCount,
    last_updated: lastUpdated,
    metrics_source: metricsSource,
    usage_source: usageSource,
    tool_calls: usage.totals.calls
  };
}

if (require.main === module) {
  const asPublic = process.argv.includes('--public') || process.env.SDD_DASHBOARD_SCOPE === 'public';
  // Only the script prints: inside the MCP server stdout is the JSON-RPC channel.
  const result = generateDashboard(undefined, { publicShowcase: asPublic });
  console.log(`✅ [Dashboard Generator] Dashboard generado exitosamente en: ${result.path}`);
}

module.exports = { generateDashboard };
