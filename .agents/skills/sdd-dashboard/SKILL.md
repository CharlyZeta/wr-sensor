---
name: sdd-dashboard
description: >
  Generates and updates the standalone Living Visual Dashboard (.sdd/dashboard.html) with real-time
  First-Pass Quality metrics, multi-layer verification matrix, timeline, and interactive contract explorer.
triggers:
  - "generate dashboard"
  - "view visual dashboard"
  - "sdd dashboard"
  - "show living telemetry"
---

# SDD-GL Living Visual Dashboard Command

This skill runs `sdd dashboard` to compile real-time telemetry from `contracts/*.md`, `.sdd/metrics.json`, and `.sdd/runs/` into `.sdd/dashboard.html`, a private standalone file for local viewing.

## Generated Visualizations
1. **Hero KPIs**: First-Pass Quality Rate (FPQR), Layer pass rate, Solve rate, and Total active contracts.
2. **AC/DC Layer Matrix**: Visual distribution of tests across Functional, Static Analysis, Security, and Architecture.
3. **Temporal Lifeline**: Resolved, active and upcoming contracts.
4. **Contract Explorer**: Live cards with progress bars and Completion Map states.

## Execution
Run `sdd dashboard` from the project root, or the MCP tool `sdd_generate_dashboard`.
