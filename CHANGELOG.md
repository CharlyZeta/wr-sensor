# Changelog

## [0.7.0] — 2026-12-23

### Added

- **`sdd verify <ID>`** runs the project command of each layer once and closes the items that run proves. An AF, BR or AC needs a green suite and a test title naming the contract and the criterion. Each result stores the command, exit code, duration, commit and whether there were uncommitted changes. `sdd_step_loop` does the same with `verify: true` and `item_id: "all"` (FEAT-0040).
- **`commands` in `.sdd/config.json`** sets the command of each layer; `SDD_LOOP_CMD_<LAYER>` still wins (FEAT-0040).
- **`sdd watch [ID]`**: a read-only terminal panel with progress per layer, the item in progress, its attempt and the one thing that needs you, if any. `--once` prints it a single time (FEAT-0042).

### Changed

- **Every ✅ is either verified or declared**: verified when SDD-GL ran the command, declared when someone reported it with `sdd loop --pass`. `sdd status`, `sdd report`, the dashboard and `sdd_get_metrics` show both. Results recorded by earlier versions count as declared (FEAT-0041).
- **The first-pass rate uses verified steps only.** Without them it is `null` in `.sdd/metrics.json` and `sdd_get_metrics`, and "sin datos" in the views. Projects that only declared results lose the percentage they used to see (FEAT-0041).
- **`verify: true` no longer assumes a command**: the static, security and architecture layers pointed to a file that only exists in this repository, and `npm test` now runs only if the project defines it. An item no test names stays open even when the suite passes (FEAT-0040).

### Fixed

- **`sdd split` keeps the area**: the parts of `FIX-UI-001` are now `FIX-UI-002` onwards instead of taking numbers from the general series (FIX-0018).

## [0.6.7] — 2026-12-23

### Security

- **The dashboard shows project text as text**: titles, intents, git data and telemetry were inserted unescaped, so HTML in a contract title could run code when the page was opened. All project data is now escaped in one place and the page carries no script (FIX-0014).
- **The dashboard loads nothing from other servers**: Tailwind, Chart.js and Lucide came from CDNs, one of them at `@latest`. Styles, icons and charts are now part of the file, which works offline and declares a restrictive Content-Security-Policy.

### Fixed

- **A verification command that hangs no longer blocks the MCP server**: with `verify: true` the command is stopped after 5 minutes, together with the processes it started, and the item is reported as FAIL. Change the limit with `SDD_LOOP_TIMEOUT_MS` (FIX-0015).
- **Contracts numbered by area (`FIX-UI-999`) were validated as features** and `sdd graph` dropped their dependencies without a word. One function now reads IDs in the CLI and the MCP server (FIX-0016).
- **`sdd graph` only read the first line of `## Depends On` / `## Depende de`**; the other dependencies were lost (FIX-0016).
- **Agent texts**: `stack.md` is optional for every agent, the coder assumes no stack, the reviewer looks for tacit assumptions, the audit starts from the core tool and the reviewer-guided retry is counted per item in `protocol/loop.md` (FIX-0017).

### Added

- **`sdd new --area UI`** (and `area` in `sdd_create_contract`) creates `FIX-UI-001`, with its own numbering per type and area (FEAT-0039).

### Changed

- **`sdd new` rejects options it does not know** instead of ignoring them.

### Tests

- 5 new suites (27 tests): `fix-0014` … `fix-0017`, `feat-0039`.

## [0.6.6] — 2026-12-23

### Fixed

- **`sdd approve` blocked contracts nobody had edited**: without a `# Gate-Mode:` line, approving also removed the blank line after `# Mode:`, so the spec fingerprint no longer matched and the first `sdd loop` answered "La spec cambió después de aprobarse". Regression from 0.6.5. A contract already blocked by it only needs its `SPEC` entry resolved and a new `sdd approve`.
- **`/sdd-feature` and `/sdd-fix` created contracts the Gate rejects** (`STORY_MISSING`) and numbered them by counting files. Commands and skills now create through `sdd new` / `sdd_create_contract`, the only source of templates.
- **`sdd new --type FIX` used the FEAT template**. It now has Reproduction Steps, Current Behavior and Expected Behavior, and no Use Case.
- **The dashboard instructions pointed to a script consumer projects do not have**. Local output is `.sdd/dashboard.html` everywhere, no empty `docs/` folder is left behind, and the generator no longer prints on the MCP server's stdout.
- **Agent templates contradicted the protocol** on both platforms: `verifier-agent` reports a finding category instead of delegating, `reviewer-agent` has separate FEAT and FIX checklists, `requirements-agent` and `sdd-gate` honour EXPRESS, and the Loop tables name `verifier-agent` and `solve-agent`.
- **`CLAUDE.md` / `AGENTS.md`** forbade implementing in every session; the rule now applies within a work item that has a contract.
- **`sdd-status`** relies on `sdd status` instead of reading every `.md` in `contracts/`.

### Added

- **`sdd init --with-agents --update`** refreshes the templates you have not edited, adds the missing ones and lists the customised ones without touching them. Untouched 0.6.5 templates are recognised by fingerprint; later installs are recorded in `.sdd/scaffold.json`.
- **`sdd doctor`** compares every template, not only the version in the orchestrators.
- **`sdd dashboard`** generates the local dashboard without an MCP client.

### Changed

- Approval texts recommend `sdd approve <ID> --yes`, run by an agent only after an explicit human yes. Editing `Status` and `Mode` by hand still works but leaves no fingerprint.

### Upgrading

- Existing projects: update the package and run `sdd init --with-agents --update`.

### Tests

- 5 new suites (31 tests): `fix-0010` … `fix-0013`, `feat-0038`.

## [0.6.5] — 2026-11-27

### Fixed — the HO-Gate and the Loop enforce what the protocol promised

- **Drafts could enter the Loop**: `sdd_step_loop` checked `Status: APPROVED` / `Mode: LOOP` as substrings anywhere in the file, so a draft whose prose mentioned them skipped the human Gate. Status and Mode are now read from the header lines only.
- **Approval fingerprint is enforced**: `sdd approve` recorded `Approved-Hash` but nothing checked it. The Loop now refuses (`NOT_WRITABLE`), logs the drift in the Ambiguity Log and sends the contract back to DRAFT/GATE when the spec changed after approval. The fingerprint excludes the sections the Loop writes (Ambiguity Log, Completion Map) and is marked `Approved-Hash-Format: 2`; contracts approved by hand or with the previous format are not blocked.
- **CRLF contracts crashed the Loop** (`Cannot read properties of undefined (reading 'split')`). Contracts are parsed as LF and written back with the line ending they had.
- **`sdd new` reissued existing IDs**: only files named exactly `FIX-NNNN.md` counted, so `02-FIX-0002-slug.md` was invisible. Header IDs and subfolders (`_descartados/`) are now counted; `sdd split` uses the same rule.
- **MCP audit measured the wrong folders**: `sdd_audit_traceability` scanned only `mcp/` and `test-sandbox/`. It now shares the corpus and rule of `sdd review` (`test_dirs`, scoped by contract ID); `untracked_domain_files` uses the new `source_dirs` key and reports `source_dirs_configured`.
- **`sdd loop --blocked` without `--item`** logged "auto" and left the item in ⏳. It now blocks the item in progress (or fails with a usage error when there is none) and honours `--layer`.
- **Protocol contradictions**: one normative 5-column Completion Map (4 columns documented as legacy), the one-section rule scoped to STRICT, "confirmados o refutados", no internal contract IDs in `protocol/`, dashboard target `.sdd/dashboard.html`, and the 4-layer rule scoped to the Main Flow in `CONSTITUTION.md`.

### Changed — a PASS needs evidence

- `sdd loop --pass` without `--evidence` is a usage error, and an MCP `PASS` with empty evidence is refused as `BLOCKED` without touching the contract, the run ledger or the metrics. The invented defaults `(sin evidencia)` and `agent-reported (no evidence supplied)` are gone.

### Tests

- 8 new suites (38 tests): `fix-0003` … `fix-0009`, `feat-0037`. `mcp-core` BR-005 fixture updated to the scoped coverage rule.

## [0.6.4] — 2026-11-06

### Added — the orchestrators ship with the package

- **`sdd init --with-agents`** scaffolds `AGENTS.md`, `CLAUDE.md`, `protocol/`, `.agents/skills/` (14), `.claude/agents/` (6) and `.claude/commands/` (6) into the project. It never overwrites: existing files are reported as skipped, so a project that already customised its orchestrator keeps them.
- **The package now carries those assets**, so a fresh install no longer starts from a hand-copied, possibly stale `AGENTS.md`. The tarball grows from 16 to 44 files (115 KB packed).
- The scaffolded `AGENTS.md`/`CLAUDE.md` declare the version being released, because `release.js` bumps that line in the same commit.
- **Tests**: init scaffold (5) — contents, copied version, `sdd sync` green in the scaffolded project, no overwrite and plain `init` unchanged.
## [0.6.3] — 2026-11-06

### Fixed — the published README contradicted itself

- **Publish status**: Known Limitations still said "not published to npm" and the 0.6.0 roadmap kept `npm publish` unchecked, while the badge and Method 0 already linked to the package. The package is live; both claims are corrected.
- **Version drift in prose**: the limitations heading said 0.5.4 and the tree said "CHANGELOG current: 0.5.2". Version literals were removed from prose; the badge, the orchestrators and the CHANGELOG are the only carriers, and `release.js --check` guards them.
- **CLI coverage**: the tree listed eleven commands and the usage table fourteen. Both now list the full set (`init`, `status`, `new`, `validate`, `next`, `report`, `approve`, `loop`, `graph`, `split`, `reconcile`, `review`, `sync`, `doctor`).
- **Agent count**: the 0.1.0 roadmap said "four bundled agents" without context; it now reads "four at the time, six today".
- **Model recommendation**: "Claude 3.5 Sonnet / Gemini 1.5 Pro" was dated; it now asks for any current frontier model with tool calling.
- **Guard**: `docs-consistency.test.js` (7) checks publish status, version-free prose, the real skill/command/agent counts against disk and `sdd sync`, and that every CLI command from `--help` appears in the README and in the tree.
## [0.6.2] — 2026-11-05

### Fixed — `contracts/` no longer chokes on a README

- **`sdd doctor` false positive**: it parsed every `*.md` in `contracts/` as a contract, so a `README.md` or a notes file failed with "encabezado ilegible". A contract is now recognized by its header (`# ID:` and `# Status:`); anything else is ignored, and only a file that *looks* like a contract (`# CONTRACT:` without a header) is still reported.
- **Same leak in `status`, `review`, `metrics` and the dashboard**: they shared the extension-only filter and listed phantom contracts with `UNKNOWN` status. Everything now goes through `listContractFiles()`, which filters by content.

### Changed — orchestrator docs

- `AGENTS.md` and `CLAUDE.md` were frozen at the v0.3.0 cycle: no User Story, no atomicity budget, no CLI. They now declare the protocol version, the Gate verdicts (`STORY_*`, `BUDGET_EXCEEDED`, `PLACEHOLDER`, `CONTRADICTION_DETECTED`), the Loop commands and the 5-column Completion Map.
- `scripts/release.js` bumps the protocol line in both orchestrators and `--check` fails when they drift, so a stale copy cannot ship.
- **Tests**: doctor (4) and orchestrator docs (5).

## [0.6.1] — 2026-11-04

### Changed — published to npm

- **`sdd-gl@0.6.0` is live on npm.** `npm i -g sdd-gl` installs `sdd` (CLI) and `sdd-gl-mcp` (server); `npx -y --package sdd-gl sdd-gl-mcp` runs the server without installing.
- README (EN/ES) gained the npm badge and a new "Method 0" that installs from the registry, ahead of the GitHub spec method.
- The `0.0.0-stage` placeholder that npm created for the first publish is deprecated in favour of `>= 0.6.0`.

## [0.6.0] — 2026-11-04

### Changed — publishable package

- **Curated surface**: `files` now publishes only `mcp/`, `bin/`, `protocol/`, `presets/` and `docs/INSTALACION.md` — 16 files, 96 KB unpacked 316 KB. `contracts/`, `.sdd/`, `test-sandbox/` and the dashboard build stay out of the tarball.
- **Renamed**: the package is now the unscoped `sdd-gl` (it was `@sdd-gl/mcp-server`). The scope required an npm organization the owner did not have, and the bare name was free.
- **Metadata**: `repository`, `bugs`, `engines` (Node >= 18) and `publishConfig.access = public`.
- **Two entry points**: `sdd-gl-mcp` (the stdio server) and `sdd` (the CLI). The misleading `sdd-gl` alias that also pointed at the server is gone.
- **Client snippets**: because there are two bins, every `npx` invocation names the one it wants (`npx -y --package sdd-gl sdd-gl-mcp`); plain `npx sdd-gl` cannot pick a bin.
- **Safety**: `prepublishOnly` runs the full suite, and a test reads `npm pack --dry-run --json` to assert that private contracts and local state can never ship.
- **Remaining**: `npm publish` with the owner account.

## [0.5.5] — 2026-11-04

### Added — `sdd review`

- **Coverage heatmap per contract**: for every contract it prints a bar, the covered/total criteria and the BR/AC split, sorted worst-first so the gaps surface.
- **Honest scoping**: a criterion counts as covered only when a test file that names the contract cites it in a test title. Contracts that share `BR-001` no longer absorb each other's coverage, and a contract without its own tests is flagged instead of scoring 100%.
- **`--json`** exposes the corpus, the per-contract breakdown and the orphan list; the exit code is 1 when gaps remain, so it can gate a pipeline.
- **Configurable**: `.sdd/config.json` accepts `test_dirs` (defaults to `test-sandbox`, `tests`, `test`).
- **Tests**: scoping isolation, title-only matching, full coverage, exit codes and JSON shape (6).

## [0.5.4] — 2026-11-03

### Added — per-criterion invalidation

- **Criterion hashes**: every AF/BR/AC keeps a normalized-text hash in `.sdd/state/<ID>.json`, and the Main Flow keeps one hash covering its steps.
- **Reconciliation**: when the spec changes, only the affected items are re-opened. An edited rule goes back to `❌`, a new rule is appended as `❌`, a deleted one is removed from the map, and a change in the Main Flow resets its four layer rows. Whitespace-only edits do not invalidate anything.
- **Automatic**: `sdd_step_loop` reconciles before claiming, so the map can never drift from the approved spec. The same behaviour is exposed explicitly through `sdd reconcile <ID>` (`--json` for tooling).
- **Tests**: single criterion, whitespace, additions, removals, Main Flow, Loop integration, CLI and state file (8).

## [0.5.3] — 2026-11-02

### Added — `sdd split` and the placeholder guard

- **`sdd split <ID>`**: proposes the cut of a contract that is not atomic. It groups criteria by the entity they mention when the contract touches several components, and otherwise splits contiguous blocks within the size budget (7 BR / 8 AC / 5 AF). Prints the proposed IDs, keeps a `## Splits` trace in the parent and, with `--write`, creates the DRAFT stubs with the assigned criteria for a human to complete.
- **Placeholder guard**: a DRAFT that still contains template text (`[completar]`, `[context]`, `[Verifiable invariant]`, …) is reported as `PLACEHOLDER` and cannot be approved, so a fresh `sdd new` is no longer approvable until it is filled in.
- **Tests**: split by budget, split by component, atomic detection and `--write` (6), plus the placeholder guard exercised through the CLI.

## [0.5.2] — 2026-11-02

### Added — CLI usage in the dashboard, work-type split, pending work, init and doctor

- **CLI counts as usage**: `sdd` invocations are recorded in `.sdd/usage.json` with `sources` (mcp/cli), `by_type` (feature/fix/unknown) and a per-command breakdown. Each call is attributed to the contract type it serves, so the dashboard answers "how much of my usage went to fixes vs features".
- **Dashboard — origin and type**: two new panels with MCP vs CLI share and FEAT/FIX/unattributed share, plus a footnote when older calls have no recorded origin.
- **Dashboard — pending work**: a section listing every contract that is not RESOLVED, with its open and in-progress items, progress bar and the exact command to run next.
- **`sdd init`**: creates `.sdd/config.json`, `contracts/` and `CONSTITUTION.md`, is idempotent, and `--private` adds the ignore rules (`contracts/*`, `.sdd/`) without duplicating lines.
- **`sdd doctor`**: read-only diagnosis (Node version, contracts, config, unreadable headers, interrupted items, MCP tools, agent frontmatter) with OK / WARN / FAIL and exit code 1 on failures.
- **Configurable layers**: `.sdd/config.json` can declare `layers`, and the metrics ledger, Completion Map builder and dashboard adapt to them; the four standard layers remain the default.
- **Tests**: CLI now covers init, doctor and usage attribution (18), dashboard covers pending and origin panels (21).
- **`sdd approve <ID> --yes`**: HO-Gate from the terminal. Refuses without explicit confirmation, validates the contract first and writes `Status: APPROVED`, `Mode: LOOP`, plus `Approved-By`, `Approved-At` and a SHA-256 fingerprint of the spec body (approval lines excluded, so re-approving identical content yields the same hash).
- **`sdd sync`**: checks that every agent skill in `.agents/skills/` has its `.claude/agents/` counterpart and vice versa, reporting drift with exit code 1. It verifies parity instead of generating files, because the two adapters are intentionally written in different languages.
- **`sdd loop <ID>`**: drives the Loop from the terminal over the same ledger: with no flag it claims the next item (persists the in-progress marker and hands the criterion, agent and test id to the agent); `--pass --evidence "..."` / `--fail --evidence "..."` record the outcome; `--blocked "reason"` logs the ambiguity and returns the contract to DRAFT/GATE.
- **`sdd graph`**: reads `depends_on` (front-matter or a `## Depends On` section), prints the topological order, the contracts ready to advance, cycles and dependencies that do not exist. `sdd next` now refuses to suggest a contract whose dependency is still pending.
- **Agent frontmatter**: `solve-agent.md` and `verifier-agent.md` now declare `name`/`description`/`tools`/`model`, so `sdd doctor` reports a clean agent check.

## [0.5.1] — 2026-11-02

### Added — neutral format, CLI, atomicity and per-project usage

- **Neutral contract format**: section aliases (English and Spanish, including `## Pasos` and `## Reproduction Steps`), numbered steps written as lists or headings, contract type resolved from front-matter or ID instead of a hardcoded prefix, and contracts located by ID so campaign-style file names work. A valid FIX is no longer rejected for being written in Spanish.
- **Read-only tools never write**: `ensureDirs` was split so only write paths create `contracts/` or `.sdd/`; telemetry does not create the ledger in an uninitialized project either.
- **CLI (`sdd`)**: `status`, `new`, `validate`, `next` and `report`, with `--json`, `--root` and stable exit codes (0 clean / 1 findings / 2 usage). Read-only commands have no side effects.
- **Atomicity at the Gate**: a required `## User Story` with a single goal (`STORY_MISSING`, `STORY_MULTI_GOAL`) and a calibrated size budget (`BUDGET_EXCEEDED`: 7 BR / 8 AC / 5 AF / 9 steps), with explicit `STORY-OK` / `BUDGET-OK` waivers. Checks apply only to DRAFT contracts, so resolved work is never invalidated retroactively.
- **Per-project usage in the dashboard**: project identity (name, branch, remote) in the header, session/ invocation /calls-per-session cards, last activity and a 14-day activity chart, all from the local ledger.
- **Structured run events**: `.sdd/runs/<ID>/events.ndjson` (append-only, one JSON object per line) next to the human-readable logs; `sdd report` reads it to build the execution report.
- **Tests**: neutral-format (7), atomicity (8), CLI (13), plus session-log and run-event assertions in the existing suites.

## [0.5.0] — 2026-10-20

### Added — Interop Mode, Inferred Assumptions, deterministic ledger, honest metrics & CI

- **Behavioral Skills Interop (`protocol/interop.md`)**: Additive protocol that resolves conflicts between the Gate/Loop state machine and global behavioral skills. Declares protocol precedence, routes every "ask" through the Ambiguity Log instead of inline questions, anchors each modified line to the approved Contract, forbids trimming the framework ceremonial, and subordinates a skill's "what I skipped" closing to the official `COMPLETION REPORT`. Without active behavioral skills it is a no-op. Wired into the startup sequence and per-agent context of `CLAUDE.md` and `AGENTS.md`.
- **Inferred Assumptions (`## Inferred Assumptions`)**: Optional, non-normative contract section (`AS-XX`) where the requirements agent records every inference it made, with the impact if it is wrong. Open items block approval; confirmed or refuted items stay as an audit trail. Assumptions never generate Completion Map criteria.
- **Deterministic Loop ledger (`sdd_step_loop`)**: The tool now builds and persists the Completion Map from the inference table when missing, claims an item (persists `⏳` and returns its context) and records the agent-reported outcome (`result` + `evidence`). State is persisted before and after every item; the server no longer fabricates `PASS`.
- **Quality metrics ledger (`.sdd/metrics.json`)**: Single source of truth for FPQR, average retries, per-layer success rates and ambiguity escalation rate. Written atomically after each Loop step; `sdd_get_metrics` returns real values (explicit zeroed defaults only when the file is absent) and the dashboard consumes the ledger.
- **Gate validator & traceability audit**: `sdd_validate_gate` enforces the structural checklist per contract type and detects BR↔AC contradictions; `sdd_audit_traceability` computes real coverage and lists genuine orphan specs instead of fixed numbers.
- **GitHub Actions CI (`.github/workflows/test.yml`)**: Runs the full suite on push and PR, verifies the MCP server exposes exactly 8 tools and answers over stdio JSON-RPC, and fails if the tracked tree is dirty. Reproducible on a clean clone without the private `contracts/` or `.sdd/` state.
- **Local MCP usage telemetry (`.sdd/usage.json`)**: Every tool invocation is counted locally (tool name, success/error, sessions, declared `clientInfo`), with atomic writes and no network calls. The dashboard renders this as "Uso local del MCP" and says "sin datos" when the ledger is empty. The generated HTML carries the data inline, so any user can publish it as their own methodology usage metric. There is no global aggregation by design, and every previously fabricated figure (requests, platform split, solve rate, historical quality curve) was removed.




## [0.4.0] — 2026-10-02

### Added — Layered Verification (AC/DC Layer), Auto-Repair, Metrics & Executable MCP Server

- **Layered Verification Protocol (AC/DC Layer)**: Extended the Completion Map to support multi-layer verification: `functional` (unit/integration/assertions), `static` (strict types & linter), `security` (vulnerabilities & secrets), and `arch` (architectural boundaries against `CONSTITUTION.md`).
- **Rapid Auto-Repair (`solve-agent` / `sdd-solve-agent`)**: Added specialized repair subagent that fixes localized syntax, lint, typing, and test assertion findings in $\le 3$ attempts without modifying public interfaces or business rules.
- **Verification Agent (`verifier-agent` / `sdd-verifier-agent`)**: Subagent dedicated to running and verifying static, security, and architectural guardrail layers.
- **Quality & Delivery Metrics (`/sdd-metrics`)**: Real-time computation and display of First-Pass Quality Rate (FPQR), average retries, and layer pass rates backed by `.sdd/metrics.json`.
- **Traceability Audit (`/sdd-audit`)**: Non-blocking inspection reporting orphan specifications (specs without tests) and untracked domain code (code without specs).
- **Executable MCP Server (`@sdd-gl/mcp-server`)**: Standard Node.js JSON-RPC stdio server in `mcp/server.js` implementing tools for contracts, gate validation, loop execution, metrics, and audits.
- **Project Constitution (`CONSTITUTION.md`)**: Optional high-level architectural rules and security guardrails respected by all agents in the Loop.

## [0.3.0] — 2026-08-25

### Added — Adaptive Governance, Glass Box Telemetry, Presets & MCP Standard

- **Adaptive Gate Governance (`GATE-EXPRESS` vs. `GATE-STRICT`)**: Eliminates spec review fatigue by enabling 1-step approvals for bugfixes and small tasks, while reserving rigorous section-by-section reviews for complex domain features.
- **Glass Box Loop (Audit & Telemetry)**: The Loop now generates an auditable execution trace in `.sdd/runs/[ID]-[timestamp].md` detailing context files inspected, diffs generated, test runner outputs, retry counts, and decision rationales.
- **Official Stack Presets**: Added zero-config presets in `presets/` for Java Spring Boot 3.x (Hexagonal/DDD), Python FastAPI (Pydantic v2/Async), and TypeScript Node.js/Bun.
- **Model Context Protocol (MCP) Server Specification**: Added `mcp/sdd-gl-mcp-spec.md` with standard JSON-RPC tool schemas (`sdd_create_contract`, `sdd_validate_gate`, `sdd_step_loop`, `sdd_log_ambiguity`, `sdd_get_status`), making SDD-GL 100% agnostic to any IDE or LLM runtime.

## [0.2.1] — 2026-08-10

### Fixed — Architectural and Protocol Enhancements

- **Split Gate Checklist**: Differentiated validation criteria in Gate mode between Features (`FEAT`) and Bugfixes (`FIX`). Bugfixes now require only Reproduction Steps and one Acceptance Criterion (`AC-001`), preventing them from getting stuck in Gate.
- **Immediate Escalation on Blockers**: Updated Loop execution logic to intercept `BLOCKED` (from coder-agent) and `NOT_WRITABLE` (from tester-agent) states, immediately triggering a return to Gate mode via the Ambiguity Log to prevent useless retry cycles.
- **Reviewer Retry Limit**: Introduced a limit of 1 reviewer-guided retry cycle in Loop mode to prevent infinite feedback loops.
- **Aligned Entity Invariants**: Removed the entity test row from criteria inference tables to keep the framework lightweight and avoid logical discrepancies.
- **QA Validated**: Architectural fixes reviewed and validated by the `sdd-tester-agent`.

## [0.2.0] — 2025-07-01

### Added — Multi-platform support

- Antigravity CLI support via `.agents/skills/` structure
- Antigravity IDE support (same skills directory)
- `AGENTS.md` — orchestrator for Antigravity (equivalent of CLAUDE.md)
- Nine Antigravity skills: sdd-gate, sdd-loop, sdd-feature, sdd-fix,
  sdd-status, sdd-requirements-agent, sdd-reviewer-agent, sdd-coder-agent,
  sdd-tester-agent
- Intent-matching triggers in all skill frontmatter (Antigravity auto-activates
  skills when user intent matches description/triggers)
- Updated plugin.json with multi-platform `platforms` section
- README installation section for Antigravity CLI and IDE
- Platform comparison table (Claude Code vs Antigravity)

### Unchanged

- protocol/ — 100% portable across all platforms
- contracts/ — same format on all platforms
- Gate/Loop logic — identical regardless of platform
- Completion Map format — identical

## [0.1.0] — 2025-07-01

### Initial release

- Gate protocol: refinamiento iterativo de spec con revisión humana obligatoria
- Loop protocol: ejecución autónoma con criterios inferidos del Contract
- Completion Map: persistencia de progreso por ítem en disco
- Crash recovery: reanudación desde el último punto guardado (⏳ al arrancar)
- Detección de contradicciones en Gate antes de permitir aprobación
- Ambiguity Log: escalado a Gate con descripción precisa del bloqueo
- Múltiples ciclos Gate/Loop por Contract con progreso acumulado
- Cuatro agentes bundled: requirements, coder, tester, reviewer
- Tres comandos: /sdd-feature, /sdd-fix, /sdd-status
- Stack-agnostic: stack.md opcional para convenciones de proyecto
