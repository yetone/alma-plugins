// SkillsEco for Alma — evidence layer for your skill population.
//
// Plain ESM, no dependencies, no build step. Wraps the local SkillsEco CLI
// (zero-dependency Python, MIT): scan/checkup/select/record/policy.
//
// Safety contract:
// - Read-only by default. Policy only proposes; nothing is deleted,
//   disabled, moved, or edited by this plugin, ever.
// - No network. No secrets. The fulfillment ledger stays local
//   (~/.skillseco/ledger.jsonl unless the user configures otherwise).
// - Paths (skill roots, ledger, CLI command) come from plugin settings
//   only — never from agent-supplied tool parameters.
// - The CLI is spawned with an argv array and shell:false, so task text
//   and notes can never become shell syntax.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PLUGIN_ID = 'skillseco';
const OUTCOMES = ['success', 'partial', 'failure', 'negative_transfer'];
const TASK_TYPES = ['research', 'build', 'review', 'write', 'visual', 'ops'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const DEFAULT_ROOTS = [
  '~/.config/alma/skills',
  '~/.claude/skills',
  '~/.codex/skills',
  '~/.agents/skills',
];

// ---------------------------------------------------------------- config

function expandHome(p) {
  if (typeof p !== 'string') return p;
  if (p === '~') return homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return join(homedir(), p.slice(2));
  return p;
}

function setting(context, key, fallback) {
  try {
    const v = context?.settings?.get?.(key, fallback);
    return v === undefined || v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

function resolveConfig(context) {
  const command = String(setting(context, 'skillseco.command', '') || '').trim();
  const ledger = String(setting(context, 'skillseco.ledger', '') || '').trim();
  let roots = setting(context, 'skillseco.roots', null);
  if (typeof roots === 'string') {
    roots = roots.split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (!Array.isArray(roots) || roots.length === 0) roots = DEFAULT_ROOTS;
  roots = roots.map(expandHome).filter((r) => typeof r === 'string' && existsSync(r));

  let timeoutMs = Number(setting(context, 'skillseco.timeoutMs', 60000));
  if (!Number.isFinite(timeoutMs)) timeoutMs = 60000;
  timeoutMs = Math.min(300000, Math.max(5000, timeoutMs));

  return {
    command,
    ledger: ledger ? expandHome(ledger) : '',
    roots,
    timeoutMs,
    remindRecord: setting(context, 'skillseco.remindRecord', true) !== false,
  };
}

// ------------------------------------------------------------- CLI runner

// Candidate invocations, in order. The user's configured command wins.
// `uvx` gives a no-install path; it may download the package on first run.
function commandCandidates(config) {
  const out = [];
  if (config.command) {
    // User's own setting: allow "path" or "path arg1 arg2" (no quoting).
    const parts = config.command.split(/\s+/).filter(Boolean);
    if (parts.length) out.push({ exe: expandHome(parts[0]), prefix: parts.slice(1), label: config.command });
  }
  out.push({ exe: 'skillseco', prefix: [], label: 'skillseco' });
  out.push({ exe: join(homedir(), '.local', 'bin', 'skillseco'), prefix: [], label: '~/.local/bin/skillseco' });
  out.push({ exe: 'uvx', prefix: ['--from', 'skillseco', 'skillseco'], label: 'uvx --from skillseco skillseco' });
  out.push({ exe: 'pipx', prefix: ['run', '--spec', 'skillseco', 'skillseco'], label: 'pipx run --spec skillseco skillseco' });
  return out;
}

let resolvedCommand = null; // cached after first success

function parseJson(text) {
  if (!text) return null;
  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}

function globalArgs(config) {
  const args = [];
  for (const root of config.roots) args.push('--roots', root);
  if (config.ledger) args.push('--ledger', config.ledger);
  return args;
}

function runCli(context, config, args) {
  const fullArgs = [...globalArgs(config), ...args];
  const candidates = resolvedCommand ? [resolvedCommand] : commandCandidates(config);
  let lastError = null;

  for (const cand of candidates) {
    let res;
    try {
      res = spawnSync(cand.exe, [...cand.prefix, ...fullArgs], {
        shell: false,
        timeout: config.timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        encoding: 'utf8',
        windowsHide: true,
      });
    } catch (err) {
      lastError = err;
      continue;
    }
    if (res.error) {
      // ENOENT etc: try the next candidate. Timeout is terminal.
      lastError = res.error;
      if (res.error.code === 'ETIMEDOUT') break;
      continue;
    }
    resolvedCommand = cand;
    const data = parseJson(res.stdout || '');
    if (res.status !== 0 && !data) {
      return {
        ok: false,
        error: {
          code: 'cli_failed',
          message: `SkillsEco CLI exited ${res.status} via ${cand.label}`,
          detail: String(res.stderr || res.stdout || '').slice(0, 1000),
        },
      };
    }
    return { ok: true, data, raw: res.stdout || '', command: cand.label, exitCode: res.status };
  }

  resolvedCommand = null;
  return {
    ok: false,
    error: {
      code: 'cli_not_found',
      message: 'SkillsEco CLI not found or timed out.',
      hint:
        'Install it with `pip install skillseco`, or install uv so `uvx --from skillseco skillseco` works, ' +
        'or set skillseco.command in plugin settings to the executable path.',
      detail: lastError ? String(lastError.message || lastError).slice(0, 500) : '',
    },
  };
}

function cliVersion(context, config) {
  const res = runCli(context, config, ['--version']);
  if (!res.ok) return null;
  const m = String(res.raw).match(/skillseco\s+([0-9][^\s]*)/i);
  return m ? m[1] : String(res.raw).trim().slice(0, 40) || null;
}

// -------------------------------------------------------------- summaries

function summarizeCheckup(data) {
  if (!data || typeof data !== 'object') return null;
  const dims = {};
  for (const [name, d] of Object.entries(data.dimensions || {})) {
    dims[name] = { score: d?.score ?? null, verdict: d?.verdict ?? null };
  }
  return {
    overallScore: data.overall_score ?? null,
    grade: data.grade ?? null,
    population: data.population ?? null,
    dimensions: dims,
    issues: (data.issues || []).slice(0, 10).map((i) => ({
      severity: i.severity, dimension: i.dimension, title: i.title, fix: i.fix,
    })),
    topActions: (data.top_actions || []).slice(0, 3).map((i) => ({
      severity: i.severity, title: i.title, fix: i.fix,
    })),
    approvalGate: data.approval_gate ?? 'checkup is read-only; fixes are proposals',
  };
}

function summarizeSelect(data) {
  if (!data || typeof data !== 'object') return null;
  return {
    runId: data.run_id ?? null,
    selectionPersisted: data.selection_persisted ?? null,
    composition: (data.composition || []).map((c) => ({
      skill: c.skill, role: c.role ?? null, score: c.score ?? null,
      exploration: !!c.exploration, quarantineTrial: !!c.quarantine_trial,
    })),
    activationChars: data.activation_chars ?? null,
    budgetChars: data.budget_chars ?? null,
    overBudget: !!data.over_budget,
    complexity: data.complexity ?? null,
    embedder: data.embedder ?? null,
    note: data.note ?? null,
    next: data.run_id
      ? 'After execution, call skillseco_record with this runId, the ACTUAL skills used, and the honest outcome.'
      : 'No run_id (record disabled or empty composition); nothing to record against.',
  };
}

function summarizePolicy(data) {
  if (!data || typeof data !== 'object') return null;
  const actions = Array.isArray(data.actions) ? data.actions : [];
  return {
    quarantine: data.quarantine ?? null,
    actionCount: actions.length,
    actions: actions.slice(0, 10).map((a) => ({
      action: a.action ?? a.type ?? null,
      composition: a.composition ?? a.skills ?? a.skill ?? null,
      evidence: typeof a.evidence === 'string' ? a.evidence.slice(0, 300) : a.evidence ?? null,
    })),
    approvalGate: 'Proposals only. Nothing is promoted, demoted, disabled, or retired without explicit user approval.',
  };
}

// ------------------------------------------------------------- validation

function cleanTask(task) {
  const t = String(task || '').trim();
  if (!t) return null;
  return t.slice(0, 2000);
}

function cleanComposition(input) {
  const list = Array.isArray(input)
    ? input
    : String(input || '').split(',').map((s) => s.trim()).filter(Boolean);
  const names = [...new Set(list.map((s) => String(s).trim()).filter(Boolean))];
  if (names.length === 0 || names.length > 32) return null;
  if (!names.every((n) => NAME_RE.test(n))) return null;
  return names;
}

function clampInt(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

function err(code, message, hint) {
  return { ok: false, error: { code, message, ...(hint ? { hint } : {}) } };
}

// ---------------------------------------------------------------- plugin

export async function activate(context) {
  const { logger, tools, commands, ui, storage } = context;
  const disposables = [];
  let statusBar = null;

  const config = () => resolveConfig(context);

  function setStatus(text, tooltip) {
    try {
      if (!statusBar && ui?.createStatusBarItem) {
        statusBar = ui.createStatusBarItem({ id: 'skillseco-health', alignment: 'right', priority: 90 });
      }
      if (statusBar) {
        statusBar.text = text;
        if (tooltip) statusBar.tooltip = tooltip;
        statusBar.show?.();
      }
    } catch (e) {
      logger?.debug?.(`SkillsEco status bar unavailable: ${e?.message || e}`);
    }
  }
  setStatus('SkillsEco: —', 'SkillsEco skill population health. Run skillseco_checkup.');

  function register(id, definition) {
    try {
      const d = tools.register(id, definition);
      if (d && typeof d.dispose === 'function') disposables.push(d);
      return d;
    } catch (e1) {
      // Older/newer Alma builds have used object-form registration.
      try {
        const d = tools.register({ id, ...definition });
        if (d && typeof d.dispose === 'function') disposables.push(d);
        return d;
      } catch (e2) {
        logger?.error?.(`SkillsEco failed to register tool ${id}: ${e2?.message || e1?.message || e2}`);
        return null;
      }
    }
  }

  // ---- skillseco_status -------------------------------------------------
  register('skillseco_status', {
    description:
      'Diagnose the SkillsEco Alma plugin: whether the SkillsEco CLI is reachable, its version, ' +
      'which skill folders will be scanned, and where the local ledger lives. Read-only.',
    outputSafetyMode: 'exact',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      const cfg = config();
      const version = cliVersion(context, cfg);
      return {
        ok: true,
        plugin: PLUGIN_ID,
        cliAvailable: !!version,
        cliVersion: version,
        command: resolvedCommand?.label ?? null,
        roots: cfg.roots,
        ledger: cfg.ledger || join(homedir(), '.skillseco', 'ledger.jsonl'),
        hint: version
          ? 'Run skillseco_checkup for the population health report.'
          : 'Install with `pip install skillseco` or set skillseco.command in plugin settings.',
      };
    },
  });

  // ---- skillseco_checkup ------------------------------------------------
  register('skillseco_checkup', {
    description:
      'Health-check the user\'s skill population across Alma, Claude Code, and Codex skill folders: ' +
      'overall score, duplicates competing for one niche, stale or never-triggered skills, evidence ' +
      'coverage, and top-3 fixes. Read-only; every fix is a proposal behind user approval. ' +
      'Use when the user asks which skills they have, whether skills duplicate/conflict, or to clean up skills.',
    outputSafetyMode: 'compact',
    parameters: {
      type: 'object',
      properties: {
        detail: { type: 'string', enum: ['summary', 'full'], default: 'summary' },
      },
      additionalProperties: false,
    },
    execute: async (params = {}) => {
      const cfg = config();
      if (cfg.roots.length === 0) {
        return err('no_roots', 'No skill folders found.', 'Create ~/.config/alma/skills or set skillseco.roots in plugin settings.');
      }
      const res = runCli(context, cfg, ['checkup']);
      if (!res.ok) return res;
      const summary = summarizeCheckup(res.data);
      if (summary) {
        setStatus(
          `SkillsEco: ${summary.grade ?? '—'} ${summary.overallScore ?? ''}`.trim(),
          `${summary.population?.active ?? '?'} active skills. Top fix: ${summary.topActions?.[0]?.title ?? 'none'}`,
        );
        try { await storage?.local?.set?.('lastCheckup', { at: Date.now(), summary }); } catch { /* non-fatal */ }
      }
      return params.detail === 'full'
        ? { ok: true, summary, report: res.data }
        : { ok: true, summary };
    },
  });

  // ---- skillseco_select -------------------------------------------------
  register('skillseco_select', {
    description:
      'Select a skill composition for a task within a context budget, using ledger credit from past ' +
      'outcomes. Records a selection event and returns a runId; after execution, report the honest ' +
      'outcome via skillseco_record. Use for complex tasks with many candidate skills. ' +
      'If Alma native discovery already picked well, prefer it — this is the auditable alternative, not a replacement.',
    outputSafetyMode: 'exact',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Task description to select skills for' },
        budgetChars: { type: 'integer', description: 'Context budget in chars of full SKILL.md activation (default 32000)' },
        taskType: { type: 'string', enum: TASK_TYPES },
        record: { type: 'boolean', default: true, description: 'Persist a selection event / runId (default true)' },
      },
      required: ['task'],
      additionalProperties: false,
    },
    execute: async (params = {}, toolContext = {}) => {
      const task = cleanTask(params.task);
      if (!task) return err('invalid_task', 'task is required.');
      const cfg = config();
      if (cfg.roots.length === 0) return err('no_roots', 'No skill folders found.');
      const args = ['select'];
      if (params.budgetChars !== undefined) {
        args.push('--budget-chars', String(clampInt(params.budgetChars, 1000, 200000, 32000)));
      }
      if (TASK_TYPES.includes(params.taskType)) args.push('--task-type', params.taskType);
      if (params.record === false) args.push('--no-record');
      args.push(task);
      const res = runCli(context, cfg, args);
      if (!res.ok) return res;
      const summary = summarizeSelect(res.data);
      if (summary?.runId) {
        try {
          await storage?.local?.set?.('pendingSelection', {
            runId: summary.runId,
            composition: summary.composition.map((c) => c.skill),
            task,
            threadId: toolContext?.threadId ?? null,
            at: Date.now(),
            reminded: false,
          });
        } catch { /* non-fatal */ }
      }
      return { ok: true, ...summary };
    },
  });

  // ---- skillseco_record -------------------------------------------------
  register('skillseco_record', {
    description:
      'Record the honest outcome of an executed task into the local SkillsEco fulfillment ledger. ' +
      'composition must list the ACTUAL skills used, not merely loaded. Outcomes: success, partial, ' +
      'failure, negative_transfer (a skill made things worse). Record failures too — load is not ' +
      'fulfillment, and the ledger is only worth what its honesty is.',
    outputSafetyMode: 'exact',
    parameters: {
      type: 'object',
      properties: {
        composition: {
          type: 'array', items: { type: 'string' },
          description: 'Actual executed skill names',
        },
        outcome: { type: 'string', enum: OUTCOMES },
        runId: { type: 'string', description: 'runId from skillseco_select; defaults to the pending selection' },
        task: { type: 'string' },
        taskType: { type: 'string', enum: TASK_TYPES },
        note: { type: 'string', description: 'Short evidence note (max 500 chars)' },
        reviewBurden: { type: 'number', description: 'Human review burden, person-minutes equivalent' },
        elapsedMin: { type: 'number' },
        contextChars: { type: 'integer' },
      },
      required: ['composition', 'outcome'],
      additionalProperties: false,
    },
    execute: async (params = {}) => {
      const composition = cleanComposition(params.composition);
      if (!composition) return err('invalid_composition', 'composition must be 1-32 valid skill names.');
      if (!OUTCOMES.includes(params.outcome)) return err('invalid_outcome', `outcome must be one of ${OUTCOMES.join(', ')}.`);

      let runId = typeof params.runId === 'string' && params.runId.trim() ? params.runId.trim() : null;
      let pending = null;
      try { pending = await storage?.local?.get?.('pendingSelection'); } catch { /* ignore */ }
      if (!runId && pending?.runId) runId = pending.runId;

      const args = [
        'record',
        '--composition', composition.join(','),
        '--outcome', params.outcome,
        '--harness', 'alma',
        '--evaluation-source', 'alma-plugin',
      ];
      if (runId) args.push('--run-id', runId);
      if (TASK_TYPES.includes(params.taskType)) args.push('--task-type', params.taskType);
      if (params.note) args.push('--note', String(params.note).slice(0, 500));
      if (Number.isFinite(Number(params.reviewBurden))) args.push('--review-burden', String(Number(params.reviewBurden)));
      if (Number.isFinite(Number(params.elapsedMin))) args.push('--elapsed-min', String(Number(params.elapsedMin)));
      if (params.contextChars !== undefined) {
        args.push('--context-chars', String(clampInt(params.contextChars, 0, 10000000, 0)));
      }
      const task = cleanTask(params.task) || (pending?.task ? cleanTask(pending.task) : null);
      if (task) args.push(task);

      const res = runCli(context, config(), args);
      if (!res.ok) return res;
      if (pending && (!runId || pending.runId === runId)) {
        try { await storage?.local?.delete?.('pendingSelection'); } catch { /* ignore */ }
      }
      return {
        ok: true,
        recorded: { composition, outcome: params.outcome, runId },
        result: res.data ?? String(res.raw || '').trim().slice(0, 1000),
        next: 'Ledger updated locally. Run skillseco_policy periodically for promote/demote/retire proposals.',
      };
    },
  });

  // ---- skillseco_policy -------------------------------------------------
  register('skillseco_policy', {
    description:
      'Selection-pressure proposals from ledger evidence: which skills to promote, demote, quarantine, ' +
      'or retire, and which compositions earned workflow status. Proposals only — nothing is changed ' +
      'without explicit user approval. Use when the user asks what to keep or retire.',
    outputSafetyMode: 'compact',
    parameters: {
      type: 'object',
      properties: {
        detail: { type: 'string', enum: ['summary', 'full'], default: 'summary' },
      },
      additionalProperties: false,
    },
    execute: async (params = {}) => {
      const cfg = config();
      if (cfg.roots.length === 0) return err('no_roots', 'No skill folders found.');
      const res = runCli(context, cfg, ['policy']);
      if (!res.ok) return res;
      return params.detail === 'full'
        ? { ok: true, summary: summarizePolicy(res.data), report: res.data }
        : { ok: true, summary: summarizePolicy(res.data) };
    },
  });

  // ---- command: skillseco.checkup ---------------------------------------
  try {
    const d = commands?.register?.('skillseco.checkup', async () => {
      const cfg = config();
      const res = runCli(context, cfg, ['checkup']);
      if (!res.ok) {
        ui?.showError?.(`SkillsEco: ${res.error.message}`);
        return res;
      }
      const s = summarizeCheckup(res.data);
      setStatus(`SkillsEco: ${s?.grade ?? '—'} ${s?.overallScore ?? ''}`.trim(),
        s?.topActions?.[0] ? `Top fix: ${s.topActions[0].title}` : 'No top fixes.');
      ui?.showNotification?.(
        `SkillsEco health ${s?.grade ?? '?'} (${s?.overallScore ?? '?'}) — ${s?.population?.active ?? '?'} active skills. ` +
        (s?.topActions?.[0] ? `Top fix: ${s.topActions[0].title}` : 'No urgent fixes.'),
        { type: 'success' },
      );
      return { ok: true, summary: s };
    });
    if (d && typeof d.dispose === 'function') disposables.push(d);
  } catch (e) {
    logger?.debug?.(`SkillsEco command registration unavailable: ${e?.message || e}`);
  }

  // ---- reminder hook: nudge once to record the pending selection --------
  try {
    const events = context.events ?? context.hooks;
    const d = events?.on?.('chat.message.didReceive', async (input) => {
      const cfg = config();
      if (!cfg.remindRecord) return;
      let pending = null;
      try { pending = await storage?.local?.get?.('pendingSelection'); } catch { return; }
      if (!pending?.runId || pending.reminded) return;
      if (pending.threadId && input?.threadId && pending.threadId !== input.threadId) return;
      pending.reminded = true;
      try { await storage?.local?.set?.('pendingSelection', pending); } catch { /* ignore */ }
      ui?.showNotification?.(
        `SkillsEco: selection ${pending.runId} is unrecorded. ` +
        'Ask Alma to record the outcome (success / partial / failure / negative_transfer).',
        { type: 'info' },
      );
    });
    if (d && typeof d.dispose === 'function') disposables.push(d);
  } catch (e) {
    logger?.debug?.(`SkillsEco reminder hook unavailable: ${e?.message || e}`);
  }

  logger?.info?.('SkillsEco plugin activated (evidence layer: checkup/select/record/policy).');

  return {
    dispose: () => {
      for (const d of disposables.splice(0)) {
        try { d.dispose(); } catch { /* ignore */ }
      }
      try { statusBar?.dispose?.(); } catch { /* ignore */ }
      logger?.info?.('SkillsEco plugin deactivated.');
    },
  };
}

export async function deactivate() {
  resolvedCommand = null;
}

// Exported for tests only; Alma uses activate/deactivate.
export const __test = {
  expandHome, resolveConfig, commandCandidates, globalArgs, parseJson,
  summarizeCheckup, summarizeSelect, summarizePolicy,
  cleanTask, cleanComposition, clampInt,
};
