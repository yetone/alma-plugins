# Changelog

## 0.1.0 — 2026-12-25

First Alma plugin MVP.

- Five tools wrapping the local SkillsEco CLI: `skillseco_status`,
  `skillseco_checkup`, `skillseco_select`, `skillseco_record`,
  `skillseco_policy`.
- Status-bar health indicator updated by checkup; `skillseco.checkup`
  command with notification summary.
- Pending-selection tracking: select stores the runId, record defaults
  to it, one reminder if a reply lands while unrecorded.
- CLI auto-detection: configured command → PATH → `~/.local/bin` →
  `uvx` / `pipx` no-install runners. Spawned with argv array,
  `shell: false`; paths come from settings only.
- Bundled wrapper skill at `skills/skillseco/SKILL.md`.
- Safety: read-only by default, policy proposals approval-gated,
  ledger local, no network.
- Tests: mocked Alma context + fake CLI end-to-end loop, validation
  rejects shell metacharacters in skill names.
