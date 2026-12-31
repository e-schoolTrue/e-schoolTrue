import { ElMessage } from 'element-plus'
import { useYearStore } from '@/stores/yearStore'
import { YEAR_CLOSED_CODE } from '@/types/year'

/**
 * Garde année clôturée — plan V3 (lecture seule, SANS UI).
 *
 * RÈGLE CLÔTURE (choix documenté `docs/year-closure-rule.md`) :
 * - Écriture REFUSÉE (`YEAR_CLOSED`) ssi `status === 'closed'`.
 * - Année passée (`end < today`) NON clôturée : écriture AUTORISÉE (seul le
 *   `status` fait foi), mais l'UI affiche un avertissement (`isPastOpenYear` /
 *   badge « Passée ouverte » + bannière YearRepartitionView) invitant à clôturer.
 *
 * Une année au `status === 'closed'` interdit toute écriture :
 * - à l'entrée d'un écran d'écriture → `warnIfClosed()` (retourne `true`,
 *   AUCUN toast/bandeau : l'UI reste silencieuse, l'appelant verrouille
 *   ses actions d'écriture via la valeur de retour) ;
 * - à l'échec IPC portant `YEAR_CLOSED` → `handleYearClosedError()` (toast error).
 */

/** Vrai si l'erreur (rejet IPC, envelope, message) signale une année clôturée. */
export function isYearClosedError(err: unknown): boolean {
  if (!err) return false
  const haystack =
    err instanceof Error
      ? `${err.message} ${JSON.stringify(err as unknown as Record<string, unknown>)}`
      : typeof err === 'string'
        ? err
        : JSON.stringify(err)
  return haystack.includes(YEAR_CLOSED_CODE)
}

/**
 * Toast d'erreur standardisé sur refus `YEAR_CLOSED`.
 *
 * @param err - Erreur d'origine (rejet IPC ou envelope `success:false`).
 */
export function handleYearClosedError(err: unknown): void {
  if (isYearClosedError(err)) {
    ElMessage.error('Année clôturée — écriture interdite (lecture seule).')
  }
}

/**
 * Indique si l'app est en lecture seule (aucune année courante ouverte :
 * getCurrent null / activeYear null ou closed). SANS UI : aucun toast ni
 * bandeau — l'appelant verrouille ses actions via la valeur de retour.
 *
 * @param _screen - Nom de l'écran (conservé pour compatibilité d'appel, ignoré).
 * @returns `true` si lecture seule (l'appelant désactive alors ses actions d'écriture).
 */
export function warnIfClosed(_screen = 'cet écran'): boolean {
  try {
    const yearStore = useYearStore()
    const readOnly = (yearStore as unknown as { isReadOnly?: boolean }).isReadOnly ?? yearStore.isClosed
    void _screen
    return !!readOnly
  } catch {
    /* Pinia indisponible (tests) : fail-open */
  }
  return false
}

/** Alias explicite du nouveau comportement (lecture seule globale). */
export const warnIfReadOnly = warnIfClosed

/**
 * Vrai si l'année est passée (`end < today`) mais NON clôturée (`status` ouvert).
 * Écriture encore autorisée (règle choisie), mais l'UI doit afficher un
 * avertissement (« Passée ouverte — pensez à clôturer »).
 */
export function isPastOpenYear(
  year: { status?: string; periodConfigurations?: Array<{ start?: unknown; end?: unknown }> } | null | undefined,
  at: Date = new Date(),
): boolean {
  try {
    if (!year || (year.status ?? 'active') === 'closed') return false
    const periods = (year as { periodConfigurations?: Array<{ end?: unknown }> }).periodConfigurations
    if (!Array.isArray(periods) || periods.length === 0) return false
    const rawEnd = (periods[periods.length - 1] as { end?: unknown })?.end
    const end = rawEnd instanceof Date ? rawEnd : new Date(rawEnd as string)
    if (Number.isNaN(end.getTime())) return false
    const endOfDay = new Date(end)
    endOfDay.setHours(23, 59, 59, 999)
    const t = at instanceof Date && !Number.isNaN(at.getTime()) ? at.getTime() : new Date().getTime()
    return endOfDay.getTime() < t
  } catch {
    return false
  }
}

/** Message d'avertissement standardisé pour une année passée non clôturée. */
export function pastOpenWarningMessage(schoolYear: string): string {
  return `Année ${schoolYear} passée mais non clôturée — écriture autorisée, pensez à la clôturer.`
}
