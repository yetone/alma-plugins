# SkillsEco for Alma

**Your Alma skills, graded.** Alma loads skills from your personal folder,
Claude Code's folder, the marketplace, and project folders. As the pile
grows, duplicates compete for one niche, some skills never trigger, and
loading everything bloats context until selection accuracy collapses.

SkillsEco is the evidence layer for that population: health checkup,
budget-aware selection, an honest local outcome ledger, and
promote/demote/retire **proposals** — nothing is deleted, disabled, or
edited without your explicit approval.

> Alma answers "who needs me?". SkillsEco answers "which of my skills
> actually work, and which should retire?"

## Tools

| Tool | What it does |
| --- | --- |
| `skillseco_status` | Diagnose CLI availability, scanned folders, ledger location |
| `skillseco_checkup` | Population health score, duplicates, stale skills, evidence coverage, top-3 fixes (read-only) |
| `skillseco_select` | Skill composition for a task within a context budget; returns a `runId` |
| `skillseco_record` | Record the honest outcome (`success` / `partial` / `failure` / `negative_transfer`) for the actual skills used |
| `skillseco_policy` | Promote/demote/quarantine/retire proposals from ledger evidence (approval-gated) |

Plus a status-bar health indicator, a `skillseco.checkup` command, a
one-time reminder when a selection is still unrecorded, and a bundled
wrapper skill (`skills/skillseco/SKILL.md`) that teaches Alma when to
run the loop.

## Install

1. Install the CLI (zero dependencies, Python 3.10+), or skip this and
   let the plugin use `uvx` as a no-install runner:

   ```bash
   pip install skillseco
   ```

2. Copy this plugin folder into Alma's plugins directory:

   ```bash
   # macOS
   mkdir -p ~/Library/Application\ Support/Alma/plugins/skillseco
   cp -R manifest.json main.js package.json README.md skills \
     ~/Library/Application\ Support/Alma/plugins/skillseco/

   # Linux
   mkdir -p ~/.config/alma/plugins/skillseco
   cp -R manifest.json main.js package.json README.md skills \
     ~/.config/alma/plugins/skillseco/
   ```

   Windows (PowerShell):

   ```powershell
   mkdir -Force $env:APPDATA\Alma\plugins\skillseco
   copy manifest.json, main.js, package.json, README.md $env:APPDATA\Alma\plugins\skillseco\
   copy -Recurse skills $env:APPDATA\Alma\plugins\skillseco\
   ```

3. Restart Alma, then Settings → Plugins → enable **SkillsEco**.
4. Ask Alma: *"Check my skills ecosystem"* — or run the
   `skillseco.checkup` command.

If the bundled skill does not surface in Settings → Skills, copy
`skills/skillseco/SKILL.md` to `~/.config/alma/skills/skillseco/SKILL.md`
and Refresh. The tools work either way.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `skillseco.command` | auto-detect | Path to the `skillseco` executable. Auto-detect tries PATH, `~/.local/bin/skillseco`, then `uvx` / `pipx` no-install runners |
| `skillseco.roots` | Alma + Claude Code + Codex + agents folders | Skill folders to scan (existing ones only) |
| `skillseco.ledger` | `~/.skillseco/ledger.jsonl` | Local fulfillment ledger path |
| `skillseco.timeoutMs` | `60000` | CLI timeout (first `uvx` run may download the package) |
| `skillseco.remindRecord` | `true` | Remind once when a selection is unrecorded |

Windows note: if `skillseco` resolves to a `.cmd` shim and spawning
fails, set `skillseco.command` to your `uvx.exe` path with arguments
(`uvx --from skillseco skillseco`) or to the full `.exe` path. The
plugin never uses a shell, so task text can never become shell syntax.

## Safety contract

Declared permissions: `tools:register`, `notifications`,
`shell:execute`, `filesystem:read`, `filesystem:write`. The last three
exist because the plugin spawns the local SkillsEco CLI, which reads
skill folders and appends to the local ledger. In exchange:

- **Read-only by default.** Checkup and policy only report and propose.
  This plugin never deletes, disables, moves, or edits a skill.
- **Local only.** No network calls. The ledger stays on your machine.
- **Paths from settings, never from the agent.** Tool parameters cannot
  point the plugin at arbitrary files or commands.
- **Honest accounting.** Recording failures and negative transfer is
  the point; loading a skill earns no credit, fulfilling does.

## Honest limits

Alma's native skill discovery is already good at single-task picks.
SkillsEco's value is the feedback loop over time — which skills earn
their context, which duplicate, which should retire — not beating
discovery on day one. Our own preregistered experiments falsified
selector-as-product and found the ledger-credit signal instead
(see `docs/SELECTION_LOOP.md` in the main repo). With an empty ledger,
checkup is inventory only; outcome judgments start after recorded runs.

## Development

Plain ESM, no dependencies, no build step.

```bash
node --check main.js   # syntax
npm test               # mocked Alma context + fake CLI, plus pure-helper tests
```

Main project: https://github.com/Greatbeing/SkillsEco · PyPI:
`pip install skillseco` · MIT licensed.
