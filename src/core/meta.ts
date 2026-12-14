import { DEFAULT_NOTE_META, Layer, NoteMeta } from "./types";

/**
 * The note options live in an HTML comment. HTML comments are invisible in
 * reading mode and Live Preview, but remain directly editable in source mode.
 *
 * Example:
 * <!-- hkn-meta {"layer":1,"delete":false,"block":true,"sync":false} -->
 */
export const META_MARKER_PREFIX = "<!-- hkn-meta ";
export const META_MARKER_SUFFIX = " -->";

const META_RE = /^[ \t]*<!--\s*hkn-meta\b([\s\S]*?)-->[ \t]*\r?\n?/m;
const FRONTMATTER_RE = /^(?:\uFEFF)?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

export interface MetaMarkerInfo {
  start: number;
  end: number;
  raw: string;
  meta: NoteMeta;
  valid: boolean;
}

export function clampLayer(value: unknown): Layer {
  const n = typeof value === "number" ? value : Number(value);
  if (n === 2) return 2;
  if (n === 3 || n === -1) return 3;
  return 1;
}

function boolValue(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    return !["0", "false", "no", "off", ""].includes(value.trim().toLowerCase());
  }
  return fallback;
}

export function normalizeMeta(raw: unknown): NoteMeta {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    layer: clampLayer(value.layer),
    deleteOriginal: boolValue(value.delete ?? value.deleteOriginal, DEFAULT_NOTE_META.deleteOriginal),
    block: boolValue(value.block ?? value.blocked, DEFAULT_NOTE_META.block),
    sync: boolValue(value.sync, DEFAULT_NOTE_META.sync),
  };
}

export function serializeMeta(meta: NoteMeta): string {
  return JSON.stringify({
    layer: meta.layer,
    delete: meta.deleteOriginal,
    block: meta.block,
    sync: meta.sync,
  });
}

export function formatMetaLine(meta: NoteMeta): string {
  return `${META_MARKER_PREFIX}${serializeMeta(meta)}${META_MARKER_SUFFIX}`;
}

export function findMetaMarker(content: string): MetaMarkerInfo | null {
  const match = META_RE.exec(content);
  if (!match) return null;
  let parsed: unknown = null;
  let valid = false;
  try {
    parsed = JSON.parse((match[1] || "").trim());
    valid = true;
  } catch {
    const objectMatch = /\{[\s\S]*\}/.exec(match[1] || "");
    if (objectMatch) {
      try {
        parsed = JSON.parse(objectMatch[0]);
        valid = true;
      } catch {
        valid = false;
      }
    }
  }
  return {
    start: match.index,
    end: match.index + match[0].length,
    raw: match[0],
    meta: normalizeMeta(parsed),
    valid,
  };
}

export function parseNoteMeta(content: string): NoteMeta {
  return findMetaMarker(content)?.meta ?? { ...DEFAULT_NOTE_META };
}

export function frontmatterEnd(content: string): number {
  const match = FRONTMATTER_RE.exec(content);
  return match ? match[0].length : 0;
}

/**
 * Inserts or updates a marker, preserving YAML frontmatter at the very top.
 * `initialMeta` lets callers infer a layer from a note's archive location
 * instead of blindly assigning the top layer.
 */
export function ensureMetaLine(
  content: string,
  initialMeta: NoteMeta = DEFAULT_NOTE_META,
): { content: string; changed: boolean; meta: NoteMeta } {
  const existing = findMetaMarker(content);
  if (existing) {
    if (existing.valid) {
      return { content, changed: false, meta: existing.meta };
    }
    const replacement = `${formatMetaLine(existing.meta)}\n`;
    const next = content.slice(0, existing.start) + replacement + content.slice(existing.end);
    return { content: next, changed: true, meta: existing.meta };
  }

  const at = frontmatterEnd(content);
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const marker = `${formatMetaLine({ ...initialMeta })}${newline}${newline}`;
  return {
    content: content.slice(0, at) + marker + content.slice(at),
    changed: true,
    meta: { ...initialMeta },
  };
}

export function updateMetaLine(
  content: string,
  patch: Partial<NoteMeta>,
): { content: string; changed: boolean; meta: NoteMeta } {
  const base = ensureMetaLine(content);
  const current = base.meta;
  const next: NoteMeta = { ...current, ...patch };
  if (
    next.layer === current.layer &&
    next.deleteOriginal === current.deleteOriginal &&
    next.block === current.block &&
    next.sync === current.sync
  ) {
    return { content: base.content, changed: base.changed, meta: next };
  }
  const existing = findMetaMarker(base.content);
  if (!existing) {
    // ensureMetaLine always leaves a marker behind; this is only a safety net.
    return ensureMetaLine(base.content);
  }
  const replacement = `${formatMetaLine(next)}\n`;
  const updated =
    base.content.slice(0, existing.start) + replacement + base.content.slice(existing.end);
  return { content: updated, changed: true, meta: next };
}

/**
 * Places text at the start of the note body, after YAML and the HKN marker.
 */
export function insertAtBodyStart(content: string, snippet: string): string {
  const withMeta = ensureMetaLine(content);
  let body = withMeta.content;
  const marker = findMetaMarker(body);
  const at = marker ? marker.end : frontmatterEnd(body);
  const newline = body.includes("\r\n") ? "\r\n" : "\n";
  const before = body.slice(0, at);
  let after = body.slice(at);
  // Avoid a run of leading blank lines in the link's immediate vicinity.
  after = after.replace(/^(?:[ \t]*\r?\n)+/, "");
  const prefix = before.length > 0 && !before.endsWith("\n") ? newline : "";
  const linkBlock = `${prefix}${snippet}${newline}${newline}`;
  return before + linkBlock + after;
}

export function stripMetaLine(content: string): string {
  return content.replace(META_RE, "");
}
