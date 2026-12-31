/**
 * Année scolaire canonique — miroir frontend de `electron/backend/lib/schoolYear.ts`.
 * Source serveur : `schoolYearMatchValues` (filtre `student:all` fait foi).
 * Le client ne refiltre strictement jamais : `matchesSchoolYearValue` couvre
 * le legacy (`'2026'` vs `'2026-2027'`, `undefined` = conservé).
 */

const CANON_RE = /^(\d{4})-(\d{4})$/;

export function isCanonicalSchoolYear(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = CANON_RE.exec(v.trim());
  if (!m) return false;
  return Number(m[2]) === Number(m[1]) + 1;
}

export function normalizeSchoolYear(raw: unknown, refDate: Date = new Date()): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (isCanonicalSchoolYear(s)) return s;
  const civil = /^(\d{4})$/.exec(s);
  if (civil) {
    const y = Number(civil[1]);
    const mo = refDate.getMonth();
    return mo >= 8 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
  }
  const m = /^(\d{4})\s*[/\-–—]\s*(\d{4}|\d{2})$/.exec(s);
  if (m) {
    const a = Number(m[1]);
    let b = Number(m[2]);
    if (m[2].length === 2) b = Math.floor(a / 100) * 100 + b;
    if (b === a + 1) return `${a}-${b}`;
    return null;
  }
  return null;
}

export function civilYearFromSchoolYear(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  const canon = CANON_RE.exec(s);
  if (canon) return canon[1];
  const civil = /^(\d{4})$/.exec(s);
  if (civil) return civil[1];
  return null;
}

/**
 * Prédicat mémoire rétro-compatible : `true` si `stored` est vide
 * (legacy sans année, conservé) ou égale au canon / à sa civile.
 */
export function matchesSchoolYearValue(stored: unknown, canon: string): boolean {
  if (!canon) return true;
  if (stored == null) return true;
  const s = String(stored).trim();
  if (!s) return true;
  if (s === canon) return true;
  const civil = civilYearFromSchoolYear(canon);
  if (civil && s === civil) return true;
  const normStored = normalizeSchoolYear(s);
  if (normStored && normStored === canon) return true;
  return false;
}

/**
 * Valeurs à matcher pour un filtre année (canon + civil), sans doublon.
 */
export function schoolYearMatchValues(raw: unknown, refDate: Date = new Date()): string[] {
  const out: string[] = [];
  const push = (v: string | null | undefined) => {
    if (v == null) return;
    const t = String(v).trim();
    if (t && !out.includes(t)) out.push(t);
  };
  const canon = normalizeSchoolYear(raw, refDate);
  if (canon) {
    push(canon);
    push(civilYearFromSchoolYear(canon));
    push(typeof raw === 'string' ? raw : null);
  } else if (raw != null) {
    push(String(raw).trim());
  }
  return out;
}

/** Plage globale [start,end] jour-entier : first.start → last.end. Null si incalculable. */
export function yearPeriodRange(year: { periodConfigurations?: Array<{ start?: unknown; end?: unknown }> } | null | undefined): { start: Date; end: Date } | null {
  const periods = (year as any)?.periodConfigurations;
  if (!Array.isArray(periods) || periods.length === 0) return null;
  const sRaw = (periods[0] as any)?.start;
  const eRaw = (periods[periods.length - 1] as any)?.end;
  const s = sRaw instanceof Date ? sRaw : new Date(sRaw);
  const e = eRaw instanceof Date ? eRaw : new Date(eRaw);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return null;
  const start = new Date(s); start.setHours(0, 0, 0, 0);
  const end = new Date(e); end.setHours(23, 59, 59, 999);
  if (start.getTime() > end.getTime()) return null;
  return { start, end };
}

/** RÈGLE DATE : vrai si `at` ∈ [start,end] (inclusif). Périodes vides/malformées → false. */
export function yearCoversDate(year: { periodConfigurations?: Array<{ start?: unknown; end?: unknown }> } | null | undefined, at: Date = new Date()): boolean {
  const r = yearPeriodRange(year);
  if (!r) return false;
  const t = at instanceof Date && !Number.isNaN(at.getTime()) ? at.getTime() : new Date().getTime();
  return t >= r.start.getTime() && t <= r.end.getTime();
}

/** Année couvrant `at` parmi `list` (ouverte uniquement), la plus récente en cas d'égalité. Null sinon. */
export function findCoveringYear<T extends { schoolYear: string; status?: string; periodConfigurations?: Array<{ start?: unknown; end?: unknown }> }>(
  list: T[],
  at: Date = new Date(),
): T | null {
  const covering = (list ?? []).filter((y) => (y.status ?? 'active') !== 'closed' && yearCoversDate(y, at));
  if (!covering.length) return null;
  return [...covering].sort((a, b) => String(b.schoolYear).localeCompare(String(a.schoolYear)))[0] ?? null;
}

/**
 * État temporel d'une année pour le badge `État` (YearRepartitionView).
 *
 * RÈGLE CLÔTURE (choix documenté `docs/year-closure-rule.md`) :
 * - `closed` : `status === 'closed'` (clôturée explicitement) → écritures REFUSÉES (YEAR_CLOSED).
 * - `current` : ouverte ET `at` ∈ [start,end] → année en cours, écriture normale.
 * - `past-open` : ouverte MAIS `end < at` (passée, jamais clôturée) → écriture
 *   AUTORISÉE (seul `status` fait foi côté `yearGuard.requireYearWritable`),
 *   mais avec AVERTISSEMENT UI (« pensez à clôturer »).
 * - `upcoming` : ouverte MAIS `start > at` (future) → écriture autorisée.
 * - `unknown` : périodes vides/malformées → ni couvrante ni datable, écriture
 *   autorisée si `status` ouvert (même tolérance que le backend).
 */
export type YearTemporalState = 'closed' | 'current' | 'past-open' | 'upcoming' | 'unknown';

export function yearTemporalState(
  year: { status?: string; periodConfigurations?: Array<{ start?: unknown; end?: unknown }> } | null | undefined,
  at: Date = new Date(),
): YearTemporalState {
  if ((year as { status?: string } | null | undefined)?.status === 'closed') return 'closed';
  const range = yearPeriodRange(year);
  if (!range) return 'unknown';
  const t = at instanceof Date && !Number.isNaN(at.getTime()) ? at.getTime() : new Date().getTime();
  if (t >= range.start.getTime() && t <= range.end.getTime()) return 'current';
  if (range.end.getTime() < t) return 'past-open';
  return 'upcoming';
}

/** Libellé FR du badge `État` pour un `YearTemporalState`. */
export function yearTemporalStateLabel(state: YearTemporalState): string {
  switch (state) {
    case 'closed': return 'Clôturée';
    case 'current': return 'En cours';
    case 'past-open': return 'Passée ouverte';
    case 'upcoming': return 'À venir';
    default: return 'Active';
  }
}
