---
name: skillseco
description: Skills ecosystem management for Alma. Use when the user asks which skills they have, whether skills duplicate or conflict, which skills to use for a task, whether a skill actually helps, or to clean up / retire skills. Runs the SkillsEco CLI (scan, checkup, select, record, policy, audit) against Alma's skill folders plus Claude Code / Codex skill folders, keeps a local fulfillment ledger, and proposes promote/demote/retire decisions for user approval. Never deletes or disables a skill without explicit user approval.
---

# SkillsEco for Alma

You manage the user's skill population as an ecosystem: inventory it, select
compositions for tasks within a context budget, record what actually
happened, and let evidence — not vibes — decide which skills get promoted,
demoted, or retired.

## Where Alma keeps skills

Scan all of these roots that exist (Alma loads from all of them):

- Personal: `~/.config/alma/skills/` (highest priority)
- Claude Code: `~/.claude/skills/`
- Codex / agents: `~/.codex/skills/`, `~/.agents/skills/`
- Project: `<workspace>/.alma/skills/` when working in a project

On Windows, `~` is the user profile folder; Alma plugins live under
`%APPDATA%/Alma/plugins/`, skills still resolve from the paths above.
If a path does not exist, skip it silently.

## Running the CLI

SkillsEco is a zero-dependency Python CLI (3.10+). Prefer, in order:

```bash
skillseco --roots ~/.config/alma/skills --roots ~/.claude/skills scan
uvx --from skillseco skillseco --roots ~/.config/alma/skills scan
pip install skillseco   # only if the user agrees to install
```

The ledger lives at `~/.skillseco/ledger.jsonl` and stays local. Never
upload it, never paste its raw contents into chat; summarize instead.

## The loop

1. **Inventory / health check** — user asks "what skills do I have",
   "clean up my skills", "are any duplicates":
   - `skillseco --roots <roots> scan` — population, niche overlaps
   - `skillseco --roots <roots> checkup` — 7-dimension score + top-3 fixes
   - `skillseco --roots <roots> audit` — duplicates, stale, incomplete contracts
   Report: total/active, duplicates competing for one niche, skills that
   never trigger, context cost if everything loaded at once, top-3 fixes.

2. **Select before a task** — complex task, many candidate skills:
   - `skillseco --roots <roots> select "<task description>"`
   Present the composition and its context cost. Selection records an
   event with a run_id; keep it for step 3. If Alma's native discovery
   already picked well, say so — do not force the selector.

3. **Record after execution** — task done:
   - `skillseco record --run-id <id> --outcome success|partial|failure|negative_transfer`
   Record honestly, including failures and negative transfer (a skill
   that made things worse). Load is not fulfillment: a skill merely
   being loaded earns no credit.

4. **Policy proposals** — user asks what to keep/retire, or monthly:
   - `skillseco --roots <roots> policy`
   - `skillseco --roots <roots> organize` (L1 reversible; L2 needs approval)
   Present promote/demote/retire proposals with their evidence
   (runs, success rate, regressions). **Approval gate: never delete,
   disable, move, or edit a skill without the user's explicit approval
   of that specific change.** Retired skills go to a cold layer and can
   be recalled (`skillseco recall <name>`), not destroyed.

## Rules

- Evidence over opinion: every claim about a skill cites ledger numbers
  (runs, outcomes) or scan facts (duplicates, staleness, contract gaps).
  Thin evidence is labeled thin.
- Selection without feedback is not the value; the loop is. If the
  ledger is empty, say the first health check is inventory only and
  outcome judgments start after recorded runs.
- Do not invent skill usage. If capture/record data is missing, say so.
- Keep reports short: score, what changed, top-3 actions, one decision
  for the user. Raw JSON only on request.
- Privacy: skill names and outcomes stay on this machine. Anonymized
  aggregate summaries may be shared only if the user asks.

## First run script

When the user first invokes this skill, run scan + checkup on the roots
that exist, then answer in this shape:

> You have N skills (M active) across Alma/Claude/Codex folders.
> Health score X (grade Y). Duplicates: ... Never-triggered: ...
> Loading everything would cost ~Z chars of context.
> Top fixes: 1... 2... 3...
> Want me to select a composition for your next task and start the ledger?
