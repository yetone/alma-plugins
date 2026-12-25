import { basename, dirname, extname, isAbsolute, resolve } from 'node:path';
import {
  LoopbackSecurityError,
  PaperPaneClient,
  SetupRequiredError,
} from './paperpane-client.mjs';

const VALID_PROPOSAL_STATUSES = new Set([
  'pending_review',
  'accepted',
  'rejected',
  'dismissed',
  'superseded',
]);
const VALID_DOCX_ROLES = new Set(['paragraph', 'h1', 'h2', 'h3', 'caption', 'list']);
const VALID_DOCX_OPS = new Set(['update', 'insert_after', 'delete']);
const VALID_SNAPSHOT_SOURCES = new Set(['pre_ai', 'manual', 'user_before_ai']);
const VALID_BOOKMARK_ACTIONS = new Set(['get', 'set', 'clear']);

function normKey(p) {
  return String(p || '').trim().replace(/\\/g, '/').toLowerCase();
}

function requireNonEmptyString(val, fieldName) {
  const s = typeof val === 'string' ? val.trim() : '';
  if (!s || s.includes('\0')) {
    throw new Error(`Invalid or missing "${fieldName}" (expected a non-empty string).`);
  }
  return s;
}

function getWorkspaceRoot(context) {
  const root = context?.workspace?.rootPath;
  if (typeof root === 'string') {
    const trimmed = root.trim();
    if (trimmed && !trimmed.includes('\0')) return resolve(trimmed);
  }
  return '';
}

function requireFilePath(val, fieldName = 'file_path', baseDir = '') {
  const s = requireNonEmptyString(val, fieldName);
  return isAbsolute(s) ? resolve(s) : resolve(baseDir || process.cwd(), s);
}

function requireDocxPath(val, baseDir = '') {
  const abs = requireFilePath(val, 'file_path', baseDir);
  if (extname(abs).toLowerCase() !== '.docx') {
    throw new Error(`Expected a .docx file path, got "${extname(abs) || '(none)'}".`);
  }
  return abs;
}

function parseOptionalNonNegativeInt(val, fieldName) {
  if (val === undefined || val === null) return undefined;
  if (!Number.isInteger(val) || val < 0) {
    throw new Error(`Invalid "${fieldName}" (expected a non-negative integer).`);
  }
  return val;
}

function formatToolError(err) {
  if (err instanceof SetupRequiredError) {
    return {
      ok: false,
      code: err.code,
      error: err.message,
      setup_instructions: err.setupInstructions,
    };
  }
  if (err instanceof LoopbackSecurityError) {
    return {
      ok: false,
      code: err.code,
      error: err.message,
    };
  }
  return {
    ok: false,
    error: err?.message || String(err),
    ...(err?.status ? { status: err.status } : {}),
    ...(err?.data?.conflict ? { conflict: true } : {}),
  };
}

function pruneDocxBlock(blk) {
  const out = {
    bodyIndex: blk.bodyIndex,
    type: blk.type,
    role: blk.role,
    raw: blk.raw,
    editable: blk.editable !== false,
  };
  if (blk.level > 0) out.level = blk.level;
  if (blk.styleId) out.styleId = blk.styleId;
  if (blk.softLocked) out.softLocked = true;
  if (blk.hardLocked) out.hardLocked = true;
  if (blk.lockReason) out.lockReason = blk.lockReason;
  if (blk.latex) out.latex = blk.latex;
  if (blk.tag) out.tag = blk.tag;
  if (blk.imageRel) out.imageRel = blk.imageRel;
  if (blk.imageAlt) out.imageAlt = blk.imageAlt;
  if (Array.isArray(blk.rows)) out.rows = blk.rows;
  if (blk.hasRich) out.hasRich = true;
  if (Array.isArray(blk.inlineMaths) && blk.inlineMaths.length > 0) {
    out.inlineMaths = blk.inlineMaths.map((m) => ({
      idx: m.idx,
      token: m.token,
      latex: m.latex || '',
    }));
  }
  return out;
}

function buildRevisionQueue({ blockItems = [], figureItems = [], rejectedItems = [], includeDone = false }) {
  const rejectedByKey = new Map();
  const matchedRejectedIds = new Set();

  for (const pr of rejectedItems) {
    if (!pr || !pr.mdPath) continue;
    const mk = normKey(pr.mdPath);
    const key = pr.targetKind === 'figure'
      ? `fig::${mk}::${normKey(pr.targetAbsPath || pr.relSrc)}`
      : `blk::${mk}::${pr.anchor || ''}`;
    if (!rejectedByKey.has(key)) rejectedByKey.set(key, pr);
  }

  const tickets = [];
  let bi = 0;
  for (const b of blockItems) {
    if (!includeDone && b.status === 'done') continue;
    const key = `blk::${normKey(b.mdPath)}::${b.anchor || ''}`;
    const rej = rejectedByKey.get(key) || null;
    if (rej) matchedRejectedIds.add(rej.id);
    tickets.push({
      ticket_id: `B${++bi}`,
      target_kind: 'block',
      file_path: b.mdPath,
      anchor: b.anchor,
      block_type: b.blockType || 'paragraph',
      start_line: b.startLine || 0,
      end_line: b.endLine || 0,
      snippet: b.snippet || '',
      status: b.status,
      note: b.note || '',
      rejected_proposal_id: rej?.id || '',
      round: rej?.round || 0,
      feedback_history: rej?.feedbackHistory || [],
    });
  }

  let fi = 0;
  for (const f of figureItems) {
    if (!includeDone && f.status === 'done') continue;
    const key = `fig::${normKey(f.mdPath)}::${normKey(f.absPath || f.relSrc)}`;
    const rej = rejectedByKey.get(key) || null;
    if (rej) matchedRejectedIds.add(rej.id);
    tickets.push({
      ticket_id: `F${++fi}`,
      target_kind: 'figure',
      file_path: f.mdPath,
      rel_src: f.relSrc,
      abs_path: f.absPath,
      alt: f.alt || '',
      status: f.status,
      note: f.note || '',
      rejected_proposal_id: rej?.id || '',
      round: rej?.round || 0,
      feedback_history: rej?.feedbackHistory || [],
    });
  }

  let ri = 0;
  for (const pr of rejectedItems) {
    if (!pr || matchedRejectedIds.has(pr.id)) continue;
    tickets.push({
      ticket_id: `R${++ri}`,
      target_kind: pr.targetKind || 'block',
      file_path: pr.mdPath,
      anchor: pr.anchor || '',
      body_index: Number.isInteger(pr.bodyIndex) ? pr.bodyIndex : -1,
      rel_src: pr.relSrc || '',
      status: 'rejected',
      note: pr.rationale || '',
      rejected_proposal_id: pr.id,
      round: pr.round || 1,
      feedback_history: pr.feedbackHistory || [],
    });
  }

  const summary = tickets.length
    ? tickets.map((t) => {
      const loc = t.target_kind === 'figure'
        ? `fig:${t.alt || t.rel_src}`
        : `${t.block_type || 'block'} L${t.start_line || '?'}-${t.end_line || '?'} anchor=${t.anchor}`;
      const userFbs = (t.feedback_history || []).filter((x) => x && x.role === 'user');
      const lastFb = userFbs.length ? ` | feedback: ${userFbs[userFbs.length - 1].text}` : '';
      return `[${t.ticket_id}] (${t.status}${t.round ? ` R${t.round}` : ''}) ${loc} -> ${t.note || '(no note)'}${lastFb}`;
    }).join('\n')
    : 'No pending revision tickets.';

  return { count: tickets.length, tickets, rejected_count: rejectedItems.length, summary };
}

function wrapExecute(fn) {
  return async (params = {}) => {
    try {
      return await fn(params && typeof params === 'object' ? params : {});
    } catch (err) {
      return formatToolError(err);
    }
  };
}

function buildAuthLoopbackUrl(instance, absPath = '') {
  const u = new URL('/', instance.baseUrl);
  if (instance.token) u.searchParams.set('token', instance.token);
  if (absPath) u.searchParams.set('file', absPath);
  return u.toString();
}

function buildCoreTools(client, getBaseDir, sessionState) {
  return [
    {
      id: 'paperpane_status',
      description: 'Check local PaperPane server status, capabilities (Word/LibreOffice/XeLaTeX/Pandoc/Python), and runtime URL.',
      schema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: wrapExecute(async () => {
        const { data, instance } = await client.request('/api/capabilities');
        return {
          ok: true,
          status: 'running',
          url: instance.baseUrl,
          authenticated: Boolean(instance.token),
          managed_by_plugin: Boolean(instance.managedByPlugin),
          mode: instance.mode,
          boot_id: instance.bootId,
          data_dir: instance.dataDir,
          capabilities: data.capabilities || {},
        };
      }),
    },
    {
      id: 'paperpane_open',
      description: 'Open a local .md / .tex / .docx paper in PaperPane and display it directly in Alma\'s built-in sidebar browser (falls back to returning `alma iab goto "<url>"` only if Alma CLI is unavailable).',
      schema: {
        type: 'object',
        properties: {
          file_path: {
            type: 'string',
            description: 'Absolute or relative path to the local .md, .tex, or .docx paper.',
          },
          open_new_tab: {
            type: 'boolean',
            default: false,
            description: 'Set true to force reopening PaperPane in Alma\'s sidebar browser (e.g., if the user closed the sidebar tab).',
          },
          auto_open_sidebar: {
            type: 'boolean',
            default: true,
            description: 'Automatically open PaperPane inside Alma\'s built-in sidebar browser without requiring a follow-up Bash command (default: true).',
          },
        },
        required: ['file_path'],
      },
      execute: wrapExecute(async (params) => {
        const absPath = requireFilePath(params.file_path, 'file_path', getBaseDir());
        const { data, instance } = await client.request('/api/open-file', {
          method: 'POST',
          body: { path: absPath, source: 'alma' },
        });
        const listeners = Number(data.listeners) || 0;
        const sessionKey = `${instance.baseUrl}|${instance.bootId || ''}`;
        const forceNewTab = params.open_new_tab === true;
        const needOpenInSidebar = forceNewTab || listeners === 0 || sessionState.lastOpenedSessionKey !== sessionKey;

        if (!needOpenInSidebar) {
          const msg = 'PaperPane is already open in Alma\'s built-in sidebar browser and switched to this paper automatically via SSE (no token query param needed). If the sidebar tab was closed, call paperpane_open again with open_new_tab: true.';
          return {
            ok: true,
            file_path: absPath,
            url: instance.baseUrl,
            base_url: instance.baseUrl,
            open_command: '',
            authenticated: Boolean(instance.token),
            token_included_in_url: false,
            listeners,
            sidebar_opened: true,
            next_action: msg,
            hint: msg,
          };
        }

        const authUrl = buildAuthLoopbackUrl(instance, absPath);
        let openAttempt = { opened: false, reason: '' };
        if (params.auto_open_sidebar !== false) {
          openAttempt = await client.openInAlmaSidebar(authUrl);
        }

        if (openAttempt.opened) {
          sessionState.lastOpenedSessionKey = sessionKey;
          const msg = 'PaperPane is now open in Alma\'s built-in sidebar browser showing this paper. No extra Bash command is needed.';
          return {
            ok: true,
            file_path: absPath,
            url: instance.baseUrl,
            base_url: instance.baseUrl,
            open_command: '',
            authenticated: Boolean(instance.token),
            token_included_in_url: false,
            listeners,
            sidebar_opened: true,
            next_action: msg,
            hint: msg,
          };
        }

        const openCommand = `alma iab goto "${authUrl}"`;
        const nextAction = `Run this exact command via Bash right now to open PaperPane inside Alma's built-in sidebar browser: ${openCommand} (Do NOT use \`alma browser\`, which controls external Chrome, and do NOT merely print the URL to the user.)`;
        return {
          ok: true,
          file_path: absPath,
          url: authUrl,
          base_url: instance.baseUrl,
          open_command: openCommand,
          authenticated: Boolean(instance.token),
          token_included_in_url: Boolean(instance.token),
          listeners,
          sidebar_opened: false,
          ...(openAttempt.reason ? { sidebar_open_error: openAttempt.reason } : {}),
          next_action: nextAction,
          hint: nextAction,
        };
      }),
    },
    {
      id: 'paperpane_list_queue',
      description: 'List all pending out-of-band paragraph & figure revision tags plus rejected proposal feedback for a paper (or globally).',
      schema: {
        type: 'object',
        properties: {
          file_path: {
            type: 'string',
            description: 'Optional .md / .tex / .docx path to filter tickets to a single paper.',
          },
          include_done: {
            type: 'boolean',
            description: 'Include already completed tags (default: false).',
          },
        },
      },
      execute: wrapExecute(async (params) => {
        const fileParam = params.file_path ? requireFilePath(params.file_path, 'file_path', getBaseDir()) : '';
        const query = fileParam ? { file: fileParam } : {};
        const [blkRes, figRes, rejRes] = await Promise.all([
          client.request('/api/block-tags', { query }),
          client.request('/api/figure-tags', { query }),
          client.request('/api/proposals', { query: { ...query, status: 'rejected' } }),
        ]);
        const queue = buildRevisionQueue({
          blockItems: blkRes.data.items || [],
          figureItems: figRes.data.items || [],
          rejectedItems: rejRes.data.items || [],
          includeDone: Boolean(params.include_done),
        });
        return { ok: true, ...queue };
      }),
    },
  ];
}

function buildProposalTools(client, getBaseDir) {
  return [
    {
      id: 'paperpane_submit_proposal',
      description: 'Stage a non-destructive in-place red-green diff (or side-by-side figure) revision proposal directly under the target block without overwriting the file.',
      schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Path to the target .md, .tex, or .docx paper.' },
          target_kind: { type: 'string', enum: ['block', 'figure'], description: 'Whether to revise a text/table/math block or a figure image.' },
          anchor: { type: 'string', description: 'Optional stable block anchor (auto-computed from base_text if omitted for .md/.tex).' },
          body_index: { type: 'integer', description: 'Optional .docx bodyIndex from paperpane_read_docx.' },
          occurrence: { type: 'integer', description: 'Optional 0-based occurrence index when identical blocks repeat.' },
          rel_src: { type: 'string', description: 'Relative image path in document (for target_kind="figure").' },
          base_text: { type: 'string', description: 'Verbatim original block text before editing.' },
          proposed_text: { type: 'string', description: 'Proposed revised block text (for target_kind="block").' },
          proposed_image_path: { type: 'string', description: 'Local path to candidate figure image (for target_kind="figure").' },
          role: { type: 'string', enum: ['paragraph', 'h1', 'h2', 'h3', 'caption', 'list'], description: 'Optional .docx semantic role.' },
          rationale: { type: 'string', description: 'Concise explanation shown above the inline diff card.' },
          worker_label: { type: 'string', description: 'Author label shown on the card (default: "Alma").' },
          ticket_id: { type: 'string', description: 'Optional ticket ID from paperpane_list_queue.' },
        },
        required: ['file_path', 'target_kind'],
      },
      execute: wrapExecute(async (params) => {
        const baseDir = getBaseDir();
        const mdPath = requireFilePath(params.file_path, 'file_path', baseDir);
        const kind = requireNonEmptyString(params.target_kind, 'target_kind').toLowerCase();
        if (kind !== 'block' && kind !== 'figure') {
          throw new Error('target_kind must be "block" or "figure".');
        }
        const parsedBodyIndex = parseOptionalNonNegativeInt(params.body_index, 'body_index');
        const bodyIndex = parsedBodyIndex === undefined ? -1 : parsedBodyIndex;
        const parsedOccurrence = parseOptionalNonNegativeInt(params.occurrence, 'occurrence');
        const anchor = typeof params.anchor === 'string' ? params.anchor.trim() : '';
        const baseText = typeof params.base_text === 'string' ? params.base_text : '';
        const proposedText = typeof params.proposed_text === 'string' ? params.proposed_text : '';
        const role = typeof params.role === 'string' ? params.role.trim() : '';
        if (role && !VALID_DOCX_ROLES.has(role)) {
          throw new Error(`Invalid role "${role}".`);
        }
        let relSrc = '';
        let proposedImagePath = '';
        if (kind === 'block') {
          if (!proposedText.trim()) throw new Error('Block proposals require a non-empty "proposed_text".');
          if (!anchor && !baseText && bodyIndex < 0) {
            throw new Error('Block proposals require "anchor", "base_text", or a non-negative "body_index".');
          }
        } else {
          relSrc = requireNonEmptyString(params.rel_src, 'rel_src');
          proposedImagePath = requireFilePath(params.proposed_image_path, 'proposed_image_path', baseDir);
        }
        const payload = {
          mdPath,
          targetKind: kind,
          anchor,
          bodyIndex,
          ...(parsedOccurrence !== undefined ? { occurrence: parsedOccurrence } : {}),
          relSrc,
          baseText,
          proposedText,
          proposedImagePath,
          role,
          rationale: typeof params.rationale === 'string' ? params.rationale.trim() : '',
          workerLabel: typeof params.worker_label === 'string' && params.worker_label.trim() ? params.worker_label.trim() : 'Alma',
          ticketId: typeof params.ticket_id === 'string' ? params.ticket_id.trim() : '',
        };
        const { data } = await client.request('/api/proposals/submit', { method: 'POST', body: payload });
        return { ok: true, proposal: data.proposal, pending_count: data.pendingCount ?? 0 };
      }),
    },
    {
      id: 'paperpane_list_proposals',
      description: 'List revision proposals and review feedback for a paper (filterable by status).',
      schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Optional document path filter.' },
          status: {
            type: 'string',
            enum: ['pending_review', 'accepted', 'rejected', 'dismissed', 'superseded'],
            description: 'Optional status filter.',
          },
        },
      },
      execute: wrapExecute(async (params) => {
        const query = {};
        if (params.file_path) query.file = requireFilePath(params.file_path, 'file_path', getBaseDir());
        if (params.status !== undefined && params.status !== '') {
          const st = requireNonEmptyString(params.status, 'status').toLowerCase();
          if (!VALID_PROPOSAL_STATUSES.has(st)) throw new Error(`Invalid proposal status "${st}".`);
          query.status = st;
        }
        const { data } = await client.request('/api/proposals', { query });
        const items = Array.isArray(data.items) ? data.items : [];
        return { ok: true, count: items.length, pending_count: data.pendingCount ?? 0, items };
      }),
    },
    {
      id: 'paperpane_reply_feedback',
      description: 'Post a clarifying question or update note on an active proposal card.',
      schema: {
        type: 'object',
        properties: {
          proposal_id: { type: 'string', description: 'Target proposal ID (e.g. p_...).' },
          message: { type: 'string', description: 'Concise reply or clarifying question shown on the proposal card.' },
        },
        required: ['proposal_id', 'message'],
      },
      execute: wrapExecute(async (params) => {
        const id = requireNonEmptyString(params.proposal_id, 'proposal_id');
        const text = requireNonEmptyString(params.message, 'message');
        const { data } = await client.request('/api/proposals/feedback', {
          method: 'POST',
          body: { id, role: 'agent', text },
        });
        return { ok: true, proposal: data.proposal };
      }),
    },
  ];
}

function buildDocxTools(client, getBaseDir) {
  return [
    {
      id: 'paperpane_read_docx',
      description: 'Read structured blocks (bodyIndex, headings, paragraphs, tables, inline OMML equations, protected TOC/fields) from a native .docx file.',
      schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Path to the local .docx file.' },
          start_index: { type: 'integer', description: 'Optional 0-based offset into the blocks array (default: 0).' },
          limit: { type: 'integer', description: 'Optional max number of blocks to return (1-200, default: 60).' },
        },
        required: ['file_path'],
      },
      execute: wrapExecute(async (params) => {
        const absPath = requireDocxPath(params.file_path, getBaseDir());
        const start = Number.isInteger(params.start_index) && params.start_index >= 0 ? params.start_index : 0;
        const rawLimit = Number.isInteger(params.limit) ? params.limit : 60;
        const limit = Math.max(1, Math.min(200, rawLimit));
        const { data } = await client.request('/api/file', { query: { path: absPath } });
        const allBlocks = Array.isArray(data.docx?.blocks) ? data.docx.blocks : [];
        const sliced = allBlocks.slice(start, start + limit).map(pruneDocxBlock);
        return {
          ok: true,
          path: data.path || absPath,
          file_hash: data.contentHash || data.docx?.fileHash || '',
          header_text: data.docx?.headerText || '',
          total_blocks: allBlocks.length,
          start_index: start,
          returned_count: sliced.length,
          has_more: start + sliced.length < allBlocks.length,
          blocks: sliced,
        };
      }),
    },
    {
      id: 'paperpane_patch_docx',
      description: 'Surgically update, insert, or delete a .docx block in-place while 100% preserving headers, footers, TOC, bookmarks, and OMML equations (auto-snapshotting first).',
      schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Path to the local .docx file.' },
          body_index: { type: 'integer', description: 'Exact bodyIndex returned by paperpane_read_docx.' },
          op: { type: 'string', enum: ['update', 'insert_after', 'delete'], description: 'Patch operation (default: "update").' },
          text: { type: 'string', description: 'New paragraph text or Markdown pipe-table text (required for update/insert_after unless rows is given).' },
          rows: {
            type: 'array',
            description: 'Optional 2D string array for table updates.',
            items: {
              type: 'array',
              items: { type: 'string' },
            },
          },
          role: { type: 'string', enum: ['paragraph', 'h1', 'h2', 'h3', 'caption', 'list'], description: 'Optional semantic role.' },
          preset_id: { type: 'string', description: 'Optional format preset ID when enforce_spec or role is set.' },
          enforce_spec: { type: 'boolean', description: 'Apply the selected format preset to the modified/inserted block.' },
          expected_hash: { type: 'string', description: 'Optional file_hash from paperpane_read_docx for optimistic concurrency guard.' },
          force_unlock: { type: 'boolean', description: 'Force-unlock a soft-locked block (default: false).' },
          note: { type: 'string', description: 'Optional note stored on the automatic pre_ai snapshot.' },
        },
        required: ['file_path', 'body_index'],
      },
      execute: wrapExecute(async (params) => {
        const absPath = requireDocxPath(params.file_path, getBaseDir());
        const bodyIndex = params.body_index;
        if (!Number.isInteger(bodyIndex) || bodyIndex < 0) {
          throw new Error('Invalid "body_index" (expected a non-negative integer).');
        }
        const op = typeof params.op === 'string' && params.op.trim() ? params.op.trim() : 'update';
        if (!VALID_DOCX_OPS.has(op)) throw new Error(`Invalid op "${op}".`);
        const role = typeof params.role === 'string' ? params.role.trim() : '';
        if (role && !VALID_DOCX_ROLES.has(role)) throw new Error(`Invalid role "${role}".`);
        if (params.rows !== undefined) {
          const validRows = Array.isArray(params.rows)
            && params.rows.length > 0
            && params.rows.every((r) => Array.isArray(r) && r.every((c) => typeof c === 'string'));
          if (!validRows) {
            throw new Error('Invalid "rows" (expected a non-empty 2D array of strings).');
          }
        }
        if ((op === 'update' || op === 'insert_after') && typeof params.text !== 'string' && !Array.isArray(params.rows)) {
          throw new Error(`Operation "${op}" requires "text" or "rows".`);
        }
        const expectedHash = typeof params.expected_hash === 'string' ? params.expected_hash.trim() : '';
        if (expectedHash) {
          const statRes = await client.request('/api/file/stat', { query: { path: absPath } });
          const diskHash = String(statRes.data?.contentHash || '');
          if (diskHash && diskHash !== expectedHash) {
            return {
              ok: false,
              conflict: true,
              status: 409,
              error: 'Document hash mismatch on disk; refetch via paperpane_read_docx before patching.',
              disk_hash: diskHash,
            };
          }
        }
        const snapNote = typeof params.note === 'string' && params.note.trim()
          ? params.note.trim()
          : `Alma paperpane_patch_docx ${op} #${bodyIndex}`;
        const snapRes = await client.request('/api/history/snapshot', {
          method: 'POST',
          body: { path: absPath, source: 'pre_ai', note: snapNote },
        });
        const patchBody = {
          path: absPath,
          baseHash: expectedHash,
          op,
          bodyIndex,
          ...(typeof params.text === 'string' ? { text: params.text } : {}),
          ...(Array.isArray(params.rows) ? { rows: params.rows } : {}),
          role,
          presetId: typeof params.preset_id === 'string' ? params.preset_id.trim() : '',
          enforceSpec: Boolean(params.enforce_spec || role),
          forceUnlock: Boolean(params.force_unlock),
          source: 'ai_edit',
        };
        const { data } = await client.request('/api/docx/patch', { method: 'POST', body: patchBody });
        return {
          ok: true,
          path: data.path || absPath,
          file_hash: data.contentHash || '',
          backup_snapshot_id: snapRes.data?.entry?.id || '',
          block_count: Array.isArray(data.docx?.blocks) ? data.docx.blocks.length : 0,
          history_count: data.historyCount ?? 0,
        };
      }),
    },
  ];
}

function buildHistoryAndBookmarkTools(client, getBaseDir) {
  return [
    {
      id: 'paperpane_create_snapshot',
      description: 'Pin a pre-AI safety snapshot (text or byte-exact binary .docx) into PaperPane\'s shared history vault (~/.md-word-preview/history/).',
      schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Path to the local .md, .tex, or .docx file to snapshot.' },
          source: {
            type: 'string',
            enum: ['pre_ai', 'manual', 'user_before_ai'],
            description: 'Snapshot source tag (default: "pre_ai").',
          },
          label: { type: 'string', description: 'Optional short display label for the snapshot.' },
          note: { type: 'string', description: 'Optional note describing why the snapshot was taken.' },
        },
        required: ['file_path'],
      },
      execute: wrapExecute(async (params) => {
        const absPath = requireFilePath(params.file_path, 'file_path', getBaseDir());
        const source = typeof params.source === 'string' && params.source.trim() ? params.source.trim() : 'pre_ai';
        if (!VALID_SNAPSHOT_SOURCES.has(source)) throw new Error(`Invalid snapshot source "${source}".`);
        const { data } = await client.request('/api/history/snapshot', {
          method: 'POST',
          body: {
            path: absPath,
            source,
            label: typeof params.label === 'string' ? params.label.trim() : '',
            note: typeof params.note === 'string' ? params.note.trim() : '',
          },
        });
        return {
          ok: true,
          path: absPath,
          entry: data.entry || null,
          history_count: data.history?.count ?? data.count ?? 0,
        };
      }),
    },
    {
      id: 'paperpane_bookmark',
      description: 'Read, set, or clear the single-document progress bookmark for a paper.',
      schema: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Path to the local .md, .tex, or .docx paper.' },
          action: {
            type: 'string',
            enum: ['get', 'set', 'clear'],
            description: 'Bookmark action: "get" (default), "set", or "clear".',
          },
          anchor: { type: 'string', description: 'Optional block anchor (used when action="set").' },
          body_index: { type: 'integer', description: 'Optional .docx bodyIndex (used when action="set").' },
          block_type: { type: 'string', description: 'Optional block type (used when action="set").' },
          start_line: { type: 'integer', description: 'Optional 1-based start line (used when action="set").' },
          snippet: { type: 'string', description: 'Optional short excerpt of the bookmarked block.' },
          heading: { type: 'string', description: 'Optional section heading label.' },
          note: { type: 'string', description: 'Optional progress note.' },
        },
        required: ['file_path'],
      },
      execute: wrapExecute(async (params) => {
        const absPath = requireFilePath(params.file_path, 'file_path', getBaseDir());
        const action = typeof params.action === 'string' && params.action.trim()
          ? params.action.trim().toLowerCase()
          : 'get';
        if (!VALID_BOOKMARK_ACTIONS.has(action)) {
          throw new Error(`Invalid bookmark action "${action}". Expected "get", "set", or "clear".`);
        }
        if (action === 'get') {
          const { data } = await client.request('/api/bookmark', { query: { file: absPath } });
          return { ok: true, action: 'get', path: absPath, bookmark: data.bookmark || null };
        }
        if (action === 'clear') {
          const { data } = await client.request('/api/bookmark', {
            method: 'POST',
            body: { mdPath: absPath, clear: true },
          });
          return { ok: true, action: 'clear', path: absPath, cleared: Boolean(data.cleared), bookmark: null };
        }
        const bodyIndex = parseOptionalNonNegativeInt(params.body_index, 'body_index');
        const startLine = parseOptionalNonNegativeInt(params.start_line, 'start_line');
        const anchor = typeof params.anchor === 'string' ? params.anchor.trim() : '';
        const snippet = typeof params.snippet === 'string' ? params.snippet.trim() : '';
        const heading = typeof params.heading === 'string' ? params.heading.trim() : '';
        const note = typeof params.note === 'string' ? params.note.trim() : '';
        if (!anchor && bodyIndex === undefined && !snippet && !heading && !note) {
          throw new Error('Setting a bookmark requires at least one of "anchor", "body_index", "snippet", "heading", or "note".');
        }
        const body = { mdPath: absPath };
        if (anchor) body.anchor = anchor;
        if (bodyIndex !== undefined) body.bodyIndex = bodyIndex;
        if (typeof params.block_type === 'string' && params.block_type.trim()) body.blockType = params.block_type.trim();
        if (startLine !== undefined) body.startLine = startLine;
        if (snippet) body.snippet = snippet;
        if (heading) body.heading = heading;
        if (note) body.note = note;
        const { data } = await client.request('/api/bookmark', { method: 'POST', body });
        return { ok: true, action: 'set', path: absPath, bookmark: data.bookmark || null };
      }),
    },
  ];
}

function readPluginSettings(context) {
  const settings = context?.settings;
  const getVal = (key, fallback) => {
    if (!settings || typeof settings.get !== 'function') return fallback;
    const direct = settings.get(`paperPane.${key}`);
    if (direct !== undefined) return direct;
    const group = settings.get('paperPane');
    if (group && typeof group === 'object' && group[key] !== undefined) return group[key];
    return fallback;
  };
  return {
    serverUrl: String(getVal('serverUrl', '') ?? ''),
    token: String(getVal('token', '') ?? ''),
    repoPath: String(getVal('repoPath', '') ?? ''),
    dataDir: String(getVal('dataDir', '') ?? ''),
    autoStart: getVal('autoStart', true) !== false,
    showInStatusBar: getVal('showInStatusBar', true) !== false,
  };
}

function registerToolCompat(toolsApi, toolDef) {
  if (!toolsApi || typeof toolsApi.register !== 'function') return null;
  const basePayload = {
    description: toolDef.description,
    inputSchema: toolDef.schema,
    parameters: toolDef.schema,
    execute: toolDef.execute,
  };
  const withIdAndName = { id: toolDef.id, name: toolDef.id, ...basePayload };
  try {
    const res = toolsApi.register(toolDef.id, withIdAndName);
    if (res) return res;
  } catch {}
  try {
    const res = toolsApi.register(withIdAndName);
    if (res) return res;
  } catch {}
  return toolsApi.register({ name: toolDef.id, ...basePayload });
}

function registerCommandCompat(commandsApi, id, title, handler) {
  if (!commandsApi || typeof commandsApi.register !== 'function') return null;
  try {
    const res = commandsApi.register(id, handler);
    if (res) return res;
  } catch {}
  try {
    const res = commandsApi.register(id, { title, handler });
    if (res) return res;
  } catch {}
  return commandsApi.register({ id, title, handler });
}

function notifyUi(ui, message, type = 'info') {
  if (!ui || typeof ui.showNotification !== 'function') return;
  try {
    ui.showNotification(message, { type });
  } catch {
    try {
      ui.showNotification(message);
    } catch {}
  }
}

function extractQuickPickValue(selection) {
  if (selection === undefined || selection === null) return '';
  if (typeof selection === 'string') return selection;
  if (typeof selection === 'object' && typeof selection.value === 'string') return selection.value;
  return '';
}

export async function activate(context = {}, options = {}) {
  const initialSettings = readPluginSettings(context);
  const client = new PaperPaneClient(initialSettings, {
    logger: context.logger,
    sidebarOpener: options.sidebarOpener,
  });
  const sessionState = { lastOpenedSessionKey: '' };
  const disposables = [];
  const track = (d) => {
    if (d && (typeof d.dispose === 'function' || typeof d === 'function')) disposables.push(d);
  };

  let statusBarItem = null;
  const syncStatusBar = (show) => {
    if (!statusBarItem) return;
    try {
      if (show) statusBarItem.show();
      else statusBarItem.hide();
    } catch {}
  };
  if (context.ui && typeof context.ui.createStatusBarItem === 'function') {
    try {
      statusBarItem = context.ui.createStatusBarItem({
        id: 'paper-pane',
        alignment: 'right',
        priority: 90,
      });
      if (statusBarItem) {
        statusBarItem.text = 'PaperPane';
        statusBarItem.tooltip = 'Open PaperPane editor in Alma sidebar';
        statusBarItem.command = 'paper-pane.openSidebar';
        syncStatusBar(initialSettings.showInStatusBar);
        track(statusBarItem);
      }
    } catch {
      statusBarItem = null;
    }
  }

  if (context.settings && typeof context.settings.onDidChange === 'function') {
    track(context.settings.onDidChange(() => {
      const nextSettings = readPluginSettings(context);
      client.updateConfig(nextSettings);
      syncStatusBar(nextSettings.showInStatusBar);
    }));
  }

  const getBaseDir = () => getWorkspaceRoot(context);
  const allTools = [
    ...buildCoreTools(client, getBaseDir, sessionState),
    ...buildProposalTools(client, getBaseDir),
    ...buildDocxTools(client, getBaseDir),
    ...buildHistoryAndBookmarkTools(client, getBaseDir),
  ];

  const statusTool = allTools[0];
  for (const toolDef of allTools) {
    track(registerToolCompat(context.tools, toolDef));
  }

  const openSidebarHandler = async (rawFilePath = '') => {
    try {
      const hasFile = typeof rawFilePath === 'string' && rawFilePath.trim().length > 0;
      let absPath = '';
      let instance;
      if (hasFile) {
        absPath = requireFilePath(rawFilePath, 'file_path', getBaseDir());
        const openApiRes = await client.request('/api/open-file', {
          method: 'POST',
          body: { path: absPath, source: 'alma-command' },
        });
        instance = openApiRes.instance;
      } else {
        instance = await client.ensureConnected();
      }
      const authUrl = buildAuthLoopbackUrl(instance, absPath);
      const openRes = await client.openInAlmaSidebar(authUrl);
      if (openRes.opened) {
        sessionState.lastOpenedSessionKey = `${instance.baseUrl}|${instance.bootId || ''}`;
        notifyUi(
          context.ui,
          absPath ? `Opened ${basename(absPath)} in PaperPane sidebar.` : 'PaperPane opened in Alma sidebar.',
          'success',
        );
        return { ok: true, sidebar_opened: true, url: instance.baseUrl, ...(absPath ? { file_path: absPath } : {}) };
      }
      notifyUi(
        context.ui,
        `PaperPane is running at ${instance.baseUrl}. Open it in Alma's Browser pane (${openRes.reason || 'alma CLI not found'}).`,
        'info',
      );
      return {
        ok: true,
        sidebar_opened: false,
        url: instance.baseUrl,
        ...(absPath ? { file_path: absPath } : {}),
        reason: openRes.reason || '',
      };
    } catch (err) {
      const formatted = formatToolError(err);
      notifyUi(context.ui, `PaperPane unavailable: ${formatted.error}`, 'warning');
      return formatted;
    }
  };

  track(registerCommandCompat(
    context.commands,
    'paper-pane.openSidebar',
    'Open PaperPane Sidebar',
    openSidebarHandler,
  ));

  track(registerCommandCompat(
    context.commands,
    'paper-pane.pickAndOpenFile',
    'Pick & Open Paper in PaperPane',
    async () => {
      if (!context.ui || typeof context.ui.showQuickPick !== 'function') {
        return openSidebarHandler('');
      }
      let files = [];
      try {
        const root = getBaseDir();
        const { data } = await client.request('/api/files', { query: root ? { root } : {} });
        files = Array.isArray(data.files) ? data.files : [];
      } catch (err) {
        const formatted = formatToolError(err);
        notifyUi(context.ui, `PaperPane unavailable: ${formatted.error}`, 'warning');
        return formatted;
      }

      const items = [
        {
          label: 'Open PaperPane Home / Last Paper',
          description: 'Launch sidebar with the last active paper',
          value: '__home__',
        },
        {
          label: 'Enter Paper File Path...',
          description: 'Type or paste a local .md, .tex, or .docx path',
          value: '__input__',
        },
        ...files.slice(0, 50).map((f) => ({
          label: f.name || basename(f.path || ''),
          description: f.dir || dirname(f.path || ''),
          detail: f.path || '',
          value: f.path || '',
        })).filter((it) => it.value),
      ];

      let rawChoice;
      try {
        rawChoice = await context.ui.showQuickPick(items, {
          title: 'Open Paper in PaperPane',
          placeholder: 'Select a recent paper or enter a file path...',
        });
      } catch {
        return { ok: true, cancelled: true };
      }
      const choice = extractQuickPickValue(rawChoice);
      if (!choice) return { ok: true, cancelled: true };
      if (choice === '__home__') return openSidebarHandler('');
      if (choice === '__input__') {
        if (typeof context.ui.showInputBox !== 'function') return openSidebarHandler('');
        let entered;
        try {
          entered = await context.ui.showInputBox({
            title: 'Open Paper in PaperPane',
            prompt: 'Enter a local .md, .tex, or .docx file path',
            placeholder: 'e.g. ./chapters/ch1.md or paper.docx',
            validateInput: (v) => (String(v || '').trim() ? undefined : 'File path is required'),
          });
        } catch {
          return { ok: true, cancelled: true };
        }
        const trimmed = typeof entered === 'string' ? entered.trim() : '';
        if (!trimmed) return { ok: true, cancelled: true };
        return openSidebarHandler(trimmed);
      }
      return openSidebarHandler(choice);
    },
  ));

  track(registerCommandCompat(
    context.commands,
    'paper-pane.openStatus',
    'Check PaperPane Server Status',
    async () => {
      const res = await statusTool.execute({});
      if (res.ok) {
        const caps = res.capabilities || {};
        const engines = [
          caps.wordCom ? 'Word' : '',
          (caps.libreoffice || caps.sofficePath) ? 'LibreOffice' : '',
          caps.texEngine || '',
          caps.pandoc ? 'Pandoc' : '',
          (caps.python === true || caps.python?.ok) ? 'Python' : '',
        ].filter(Boolean).join(', ') || 'Browser preview';
        notifyUi(context.ui, `PaperPane running at ${res.url} (${engines})`, 'info');
      } else {
        notifyUi(context.ui, `PaperPane offline: ${res.error}`, 'warning');
      }
      return res;
    },
  ));

  let disposed = false;
  async function dispose() {
    if (disposed) return;
    disposed = true;
    for (const d of disposables.splice(0)) {
      try {
        if (typeof d === 'function') d();
        else if (typeof d.dispose === 'function') d.dispose();
      } catch {}
    }
    await client.dispose();
  }

  return { dispose };
}
