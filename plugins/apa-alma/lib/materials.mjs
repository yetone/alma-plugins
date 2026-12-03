/**
 * Targeted reads of the kernel's materials file (`apa_read_file` with `catalog` / `material`), the same
 * selection and paging as Hermes' `tools/files.py`.
 */
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** a < b for a date or an RFC3339 time on either side; a date compares by day. */
function before(a, b) {
  if (isDate(a) || isDate(b)) return a.slice(0, 10) < b.slice(0, 10);
  const [x, y] = [Date.parse(a), Date.parse(b)];
  return Number.isNaN(x) || Number.isNaN(y) ? a < b : x < y;
}

function inWindow(t, since, until) {
  if (!since && !until) return true;
  if (!t) return false;
  return (!since || !before(t, since)) && (!until || before(t, until));
}

/** Entries at a catalog path such as 'activity[]', 'activity[].entries[]' or 'open_items.items[]'. */
function walk(body, listPath) {
  let current = [body];
  for (const part of listPath.split(".")) {
    const many = part.endsWith("[]");
    const key = many ? part.slice(0, -2) : part;
    current = current.flatMap((c) => {
      const v = c?.[key];
      if (many) return Array.isArray(v) ? v : [];
      return v === undefined || v === null ? [] : [v];
    });
  }
  return current;
}

const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

/** `pageBytes(buf, offset, limit)` is the caller's UTF-8 safe byte pager. Throws with the reason on bad selections. */
export function readMaterials(buf, { catalog, material, since, until, from, to, limit, offset }, pageBytes) {
  const doc = parse(buf.toString("utf8"));
  if (!Array.isArray(doc?.materials)) throw new Error("not a materials file (no 'materials' list); read it with offset/limit");
  // The kernel writes the catalog; older files get names and sizes only.
  const cat = Array.isArray(doc.catalog) ? doc.catalog : doc.materials.map((m) => ({ name: m.Name, bytes: Buffer.byteLength(String(m.Body ?? "")) }));
  if (catalog && !material) {
    return {
      ok: true,
      total_bytes: buf.length,
      materials_count: cat.length,
      messages: (doc.messages || []).length,
      usage: "material=<name> returns one; narrow with since/until (on its time_fields, since inclusive, until exclusive) or from/to (entry numbers, to exclusive); matched_from counts matches from `from`; continue with next_from while has_more. The whole file can also be paged with offset/limit",
      catalog: cat,
    };
  }
  const mat = doc.materials.find((m) => m.Name === material);
  if (!mat) throw new Error(`no material named '${material}'; have: ${cat.map((c) => c.name).join(", ")}`);
  const entry = cat.find((c) => c.name === material) || {};
  const raw = String(mat.Body ?? "");
  const body = parse(raw);
  const list = entry.list && body && typeof body === "object" ? walk(body, entry.list) : null;
  if (!list) {
    // Not a list of entries: the whole body, paged by bytes.
    if (since || until || from !== undefined || to !== undefined) {
      throw new Error(`material '${material}' has no entries to select; read it without since/until/from/to`);
    }
    return { material, ...pageBytes(Buffer.from(raw), offset, limit) };
  }
  const fields = entry.time_fields || [];
  if ((since || until) && fields.length === 0) throw new Error(`material '${material}' has no time field; select with from/to`);
  const timeOf = (e) => fields.map((f) => e?.[f]).find((v) => typeof v === "string" && v) || "";
  const lo = Number(from) || 0;
  const hi = to === undefined ? list.length : Math.min(Number(to), list.length);
  const matched = [];
  for (let i = Math.max(0, lo); i < hi; i++) if (inWindow(timeOf(list[i]), since, until)) matched.push(i);
  const picked = [];
  let size = 0;
  let next = null;
  for (const i of matched) {
    const b = Buffer.byteLength(JSON.stringify(list[i]));
    if (picked.length && size + b > limit) {
      next = i;
      break;
    }
    picked.push(i);
    size += b;
  }
  const out = {
    ok: true,
    material,
    list: entry.list,
    time_fields: fields,
    entries_total: list.length,
    matched_from: matched.length,
    returned: picked.length,
    returned_bytes: size,
    has_more: next !== null,
    next_from: next,
    totals: entry.totals || {},
    entries: picked.map((i) => ({ ...list[i], _n: i })),
  };
  if (next !== null) out.notice = `${matched.length - picked.length} matching entries left; continue with from=${next} (same since/until)`;
  const others = Object.fromEntries(Object.entries(body).filter(([k]) => k !== material));
  if (Object.keys(others).length) {
    // Only with the first page, so paging does not repeat them.
    if (!lo) out.other_fields = others;
    else out.other_fields_note = `fields beside the entries (${Object.keys(others).join(", ")}) come with the from=0 page only`;
  }
  return out;
}
