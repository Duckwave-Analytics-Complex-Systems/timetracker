// The words of the progress report and the blocks it shares with the Overview
// tab. The desktop shows the English written next to each key. The Android
// app calls `setReportText` so the same report comes out in the phone's
// language: `t(key, params)` returns the text for a key, or null to keep the
// English. Keys starting with "pdf." are the report's own; "health." and
// "phaseStatus." are the same keys the app already uses on its screens.
import { HEALTH, isMilestone, phaseStatusLabel } from './metrics.js';

let hooks = { t: null, note: null, summary: null, lang: 'en' };

/**
 * { t(key, params) -> string | null, note(n) -> string, summary(name, m) -> string, lang }.
 * Leave any of them out to keep its English default.
 */
export function setReportText(next) {
  hooks = { ...hooks, ...next };
}

/** The language tag for the exported file's <html lang>. */
export const reportLang = () => hooks.lang || 'en';

/**
 * The text for `key`. `en` is the English, with `{name}` filled from `params`;
 * it can be { one, other }, picked by `params.count`, as in the app's dictionaries.
 */
export function L(key, en, params) {
  const translated = hooks.t?.(key, params);
  if (translated != null) return translated;
  let s = typeof en === 'object' ? (params?.count === 1 ? en.one : en.other) : en;
  if (params) s = s.replace(/\{(\w+)\}/g, (m, name) => (params[name] != null ? String(params[name]) : m));
  return s;
}

/** A health code's label ("On track"). */
export const healthText = (code) => L(`health.${code}`, HEALTH[code].label);

/** { text, tone } for a phase row's status. */
export function statusText(row) {
  const st = phaseStatusLabel(row);
  const key = isMilestone(row) ? `ms${row.status[0].toUpperCase()}${row.status.slice(1)}` : row.status;
  return { text: L(`phaseStatus.${key}`, st.text), tone: st.tone };
}

/** One health note from computeMetrics(): `text` is its English. */
export const noteText = (n) => hooks.note?.(n) ?? n.text;

/** The summary sentence, or null to use the English summarySentence(). */
export const summaryText = (name, m) => hooks.summary?.(name, m) ?? null;
