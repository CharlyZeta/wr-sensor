---
name: sdd-fix
description: >
  Use this skill to start a bugfix work item in SDD-GL. Creates a minimal Contract in contracts/
  with Status: DRAFT and Mode: GATE, structured around a User Story, Reproduction Steps, Current Behavior,
  Expected Behavior, and a single AC-001 that fails today and passes after the fix.
  Use when the user mentions a bug, regression, error, or unexpected behavior to fix.
  Do NOT use for new features — use sdd-feature instead.
triggers:
  - "fix bug"
  - "bug fix"
  - "regression"
  - "something broke"
  - "unexpected behavior"
  - "error in"
  - "broken"
---

# SDD-GL — /sdd-fix (Antigravity)

## Purpose
Start a FIX work item. Minimal Gate — User Story, Reproduction Steps and AC-001.

## Steps

1. Create the contract with the core, which assigns the ID and the current structure:
   `sdd new "bug description" --type FIX` (or the MCP tool `sdd_create_contract`).
   If the project numbers by area, add `--area UI` → `FIX-UI-001`.
   If neither is available → tell the user to run `npm install -g sdd-gl` and stop. Never write
   the contract by hand: the structure the Gate requires lives in the core.
2. Fill in only what the description states. Record each inference as `- [ ] AS-XX` in
   `Inferred Assumptions`.
3. Report to the user with the minimal checklist, and stop.

## Key differences from FEAT

| Element            | FEAT                    | FIX                          |
|--------------------|-------------------------|------------------------------|
| User Story         | Exactly one goal        | Required, no single-goal lint |
| Use Case           | Required                | Not required                 |
| Reproduction Steps | Not applicable          | At least 3 steps             |
| Alternative Flows  | At least 1 or "ninguno" | Omit unless relevant         |
| Business Rules     | Required                | Only if rule-related bug     |
| Min. AC            | 1 AC-XXX                | 1 AC-XXX                     |
| Gate steps         | Multiple (STRICT)       | One (EXPRESS)                |

## Output to user

```
✅ Contract created: contracts/FIX-XXXX.md

📋 Quick fix — complete only:
   - [ ] User Story
   - [ ] Reproduction Steps (3 steps minimum)
   - [ ] AC-001: GIVEN [buggy state] WHEN [action] THEN [correct result]
         (must fail today and pass after the fix)

🔎 Check with: sdd validate FIX-XXXX
⏸️  When ready: sdd approve FIX-XXXX --yes
```

Approval is a human decision: run `sdd approve` only after an explicit yes from the human for
that contract.

## What this skill does NOT do
- Reproduce the bug or search for its root cause
- Skip Gate even if the fix seems obvious
- Change Status or Mode
