---
name: sdd-feature
description: >
  Use this skill to start a new feature work item in SDD-GL. Creates a Contract file in
  contracts/ with Status: DRAFT and Mode: GATE, populates Intent and a basic Use Case from
  the description, and leaves BR, AC, and AF for the human to complete.
  Use when the user says "new feature", "start feature", "create feature", or provides a
  feature description to track. Do NOT use for bug fixes — use sdd-fix instead.
triggers:
  - "new feature"
  - "start feature"
  - "create feature"
  - "add feature"
  - "implement feature"
---

# SDD-GL — /sdd-feature (Antigravity)

## Purpose
Start a new FEAT work item. Create the Contract in DRAFT and enter Gate mode.

## Steps

1. Create the contract with the core, which assigns the ID and the current structure:
   `sdd new "description" --type FEAT` (or the MCP tool `sdd_create_contract`).
   If the project numbers by area, add `--area UI` → `FEAT-UI-001`.
   If neither is available → tell the user to run `npm install -g sdd-gl` and stop. Never write
   the contract by hand: the structure the Gate requires lives in the core.
2. Fill in only what the description implies: `Intent`, `User Story` (one goal) and a basic
   3-step `Main Flow`. Record each inference as `- [ ] AS-XX` in `Inferred Assumptions`.
3. Report to the user with the checklist of what to complete, and stop.

## Output to user

```
✅ Contract created: contracts/FEAT-XXXX.md

📋 Complete these sections before approving:
   - [ ] User Story (exactly one goal)
   - [ ] Alternative Flows (at least 1, or "ninguno")
   - [ ] Business Rules (BR-XXX as verifiable invariants)
   - [ ] Acceptance Criteria (AC-XXX in GIVEN/WHEN/THEN format)
   - [ ] Inferred Assumptions (confirm or refute every AS-XX)

🔎 Check with: sdd validate FEAT-XXXX
⏸️  When ready: sdd approve FEAT-XXXX --yes
```

Approval is a human decision: run `sdd approve` only after an explicit yes from the human for
that contract.

## What this skill does NOT do
- Generate implementation code
- Complete BR, AC, or AF sections automatically
- Change Status or Mode
