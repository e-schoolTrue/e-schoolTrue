import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { ElMessage } from 'element-plus'
import type { YearRepartitionResponse, SchoolLevel } from '@/types/year'
import { YEAR_CLOSED_CODE, YEAR_OUT_OF_RANGE_CODE } from '@/types/year'
import { normalizeLevel, SCHOOL_LEVELS } from '@/types/schoolLevel'
import { findCoveringYear } from '@/utils/schoolYear'

/** Clé de persistance de l'année active (localStorage). */
export const YEAR_STORAGE_KEY = 'activeYear'

/**
 * Normalise un libellé d'année scolaire pour déduplication login.
 * - trim, séparateurs `/`, `–`, `—` → `-`, espaces supprimés.
 * - suffixe 2 chiffres `2025-26` → `2025-2026`.
 * - sinon valeur trimmée telle quelle (jamais null → `''` = ignorée).
 */
export function normalizeSchoolYearKey(raw: unknown): string {
  if (raw == null) return ''
  let s = String(raw).trim()
  if (!s) return ''
  s = s.replace(/[/–—]/g, '-').replace(/\s*-\s*/g, '-').replace(/\s+/g, '')
  const m = /^(\d{4})-(\d{2}|\d{4})$/.exec(s)
  if (m) {
    const a = Number(m[1])
    let bStr = m[2]
    if (bStr.length === 2) bStr = String(a + 1)
    return `${m[1]}-${bStr}`
  }
  return s
}

/**
 * Déduplique des répartitions par année scolaire normalisée.
 * - 3 lignes (préscolaire/primaire/secondaire) même `schoolYear` → 1 seule.
 * - Représentant = première avec `isCurrent`, sinon active, sinon première.
 * - Tri décroissant (`2026-2027` avant `2025-2026`).
 */
export function dedupeYearsBySchoolYear<T extends Pick<YearRepartitionResponse, 'id' | 'schoolYear' | 'isCurrent' | 'status'>>(
  rows: T[],
): T[] {
  const groups = new Map<string, T[]>()
  for (const y of rows) {
    const key = normalizeSchoolYearKey((y as { schoolYear?: unknown }).schoolYear)
    if (!key) continue
    const arr = groups.get(key)
    if (arr) arr.push(y)
    else groups.set(key, [y])
  }
  const out: T[] = []
  for (const [, siblings] of groups) {
    const ranked = [...siblings].sort((a, b) => {
      const ac = a.isCurrent === true ? 0 : 1
      const bc = b.isCurrent === true ? 0 : 1
      if (ac !== bc) return ac - bc
      const aOpen = ((a as { status?: string }).status ?? 'active') !== 'closed' ? 0 : 1
      const bOpen = ((b as { status?: string }).status ?? 'active') !== 'closed' ? 0 : 1
      if (aOpen !== bOpen) return aOpen - bOpen
      return Number((a as { id?: number }).id ?? 0) - Number((b as { id?: number }).id ?? 0)
    })
    const rep = ranked[0]
    if (rep) out.push(rep)
  }
  return out.sort((a, b) => String(b.schoolYear).localeCompare(String(a.schoolYear)))
}

/**
 * Flag posé AVANT clear() lors d'un import/restore : survit au
 * window.location.reload() dev et force un refetch APRÈS reload avec
 * activeYear repersisté via init(null). Supprimé après consommation
 * (App.vue onMounted + LoginView loadYears).
 */
export const PENDING_DB_REFRESH_KEY = 'eschool:pending-db-refresh'

type IpcInvoke = (channel: string, ...args: unknown[]) => Promise<unknown>
type IpcEnvelope<T> = { success?: boolean; data?: T | null; message?: string; error?: string; code?: string }

function getIpc(): IpcInvoke | undefined {
  const w = window as unknown as { ipcRenderer?: { invoke: IpcInvoke } }
  return typeof w.ipcRenderer?.invoke === 'function' ? w.ipcRenderer.invoke.bind(w.ipcRenderer) : undefined
}

function unwrapList(res: unknown): YearRepartitionResponse[] {
  const data = (res as IpcEnvelope<unknown>)?.data ?? res
  if (Array.isArray(data)) return data as YearRepartitionResponse[]
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>
    for (const key of ['years', 'items', 'rows', 'list']) {
      if (Array.isArray(obj[key])) return obj[key] as YearRepartitionResponse[]
    }
  }
  return []
}

function unwrapOne<T>(res: unknown): T | null {
  const env = res as IpcEnvelope<T>
  if (env && typeof env === 'object' && 'success' in env) return (env.data ?? null) as T | null
  return (res ?? null) as T | null
}

/**
 * RÈGLE DATE — année en cours ssi today ∈ [start,end].
 * Cherche la couvrante dans `rows` (ouvertes uniquement), la plus récente
 * en cas d'égalité. Périodes vides/malformées → ignorées. Jamais de fallback
 * "plus récente", jamais de flag `isCurrent` arbitraire.
 */
export function findCurrentYearByDate<T extends Pick<YearRepartitionResponse, 'schoolYear' | 'status' | 'periodConfigurations'>>(
  rows: T[],
  at: Date = new Date(),
): T | null {
  return findCoveringYear(rows as any, at) as unknown as T | null;
}

function isClosedError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? `${err.message} ${(err as { code?: string }).code ?? ''}`
      : typeof err === 'string'
        ? err
        : JSON.stringify(err ?? '')
  return msg.includes(YEAR_CLOSED_CODE)
}

function isOutOfRangeError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? `${err.message} ${(err as { code?: string }).code ?? ''}`
      : typeof err === 'string'
        ? err
        : JSON.stringify(err ?? '')
  return msg.includes(YEAR_OUT_OF_RANGE_CODE)
}

/**
 * Store année scolaire active — plan V3 + verrou global.
 *
 * Règle produit : AUCUN sélecteur d'année en cours de session.
 * Le header (`dashbord-menu.vue`) affiche l'année en LECTURE SEULE
 * (el-tag, sans dropdown, sans @change). L'année de travail est choisie
 * AU LOGIN puis reste figée pour la session.
 *
 * GARDE-FOU — `setActiveYear` / `setViewYear` (VIEW, consultation manuelle) :
 * - `LoginView` (choix initial, toute année existante open/closed),
 * - `YearRepartitionView` admin (bouton « Consulter », resynchro post-promotion).
 * `promoteToCurrent` (PROMOTION isCurrent serveur) : UNIQUEMENT
 * `YearRepartitionView` admin (gouvernance, après `yearRepartition:setCurrent`,
 * garde plage YEAR_OUT_OF_RANGE conservée).
 * Tout autre appel est INTERDIT (notamment aucun switch dans le menu).
 * - `fetchList` / `fetchCurrent` : lectures autorisées partout (warm store,
 *   N-1 réinscription, bornes rapports) — elles ne changent JAMAIS `activeYear`.
 * - AUCUN écran métier n'expose de sélecteur ou de champ année (même disabled) :
 *   consommation silencieuse de `activeYear` / `currentSchoolYear`.
 *
 * - `activeYear` : année de travail globale (persistée localStorage `activeYear`).
 * - `list` : toutes les répartitions (`yearRepartition:getAll` canonique → `year:list` → `year:getAll`).
 * - `setActiveYear` : réservé au login (`LoginView`) et à la gouvernance
 *   admin (`YearRepartitionView.setCurrentYear` synchronise le store après
 *   `yearRepartition:setCurrent` serveur).
 * - Année clôturée (`status === 'closed'`) = lecture seule : les écrans
 *   d'écriture doivent appeler `warnIfClosed()` (voir `@/composables/useYearGuard`).
 *
 * Chaînage login : `userStore.setUser(u)` PUIS `yearStore.init(defaultYear)` —
 * voir `LoginView.vue`. Guard router : année exigée, redirect
 * `/school-repartition` si absente (sans proposer de switch).
 */
export const useYearStore = defineStore('year', () => {
  // --- State ---
  const activeYear = ref<YearRepartitionResponse | null>(null)
  const list = ref<YearRepartitionResponse[]>([])
  const loading = ref(false)
  const initialized = ref(false)

  // --- Computed ---
  const activeYearId = computed(() => activeYear.value?.id ?? null)
  const currentSchoolYear = computed(() => activeYear.value?.schoolYear ?? '')
  /** Vrai si l'année active est clôturée → lecture seule. */
  const isClosed = computed(() => activeYear.value?.status === 'closed')
  const isCurrent = computed(() => activeYear.value?.isCurrent === true)
  /**
   * Lecture seule globale : vrai quand AUCUNE année courante ouverte.
   * - `activeYear` null (getCurrent null, DB vide ou clôture sans N+1),
   * - ou année clôturée,
   * - ou année non courante (stale / pas encore définie courante).
   * Se lève automatiquement dès qu'une nouvelle année est créée +
   * définie courante (`setActiveYear` → année ouverte courante).
   * Alias `writeLocked` conservé pour les vues existantes.
   */
  const isReadOnly = computed(
    () =>
      activeYear.value == null ||
      activeYear.value.status === 'closed' ||
      activeYear.value.isCurrent !== true,
  )
  const writeLocked = computed(() => isReadOnly.value)

  // --- 3 niveaux : sélecteurs par niveau (PRESCOLAIRE / PRIMAIRE / SECONDAIRE) ---
  /** Niveau normalisé d'une ligne (`null` = année unique legacy). */
  function levelOf(year: YearRepartitionResponse | null | undefined): SchoolLevel | null {
    if (!year) return null
    return normalizeLevel((year as { level?: unknown }).level)
  }

  /** Lignes d'un niveau (`null` = legacy sans niveau). */
  function yearsForLevel(level: SchoolLevel | null): YearRepartitionResponse[] {
    if (level == null) return list.value.filter((y) => levelOf(y) == null)
    return list.value.filter((y) => levelOf(y) === level)
  }

  /** Regroupement par niveau + legacy (clé `LEGACY` = sans niveau). */
  const yearsByLevel = computed<Record<SchoolLevel | 'LEGACY', YearRepartitionResponse[]>>(() => ({
    PRESCOLAIRE: yearsForLevel('PRESCOLAIRE'),
    PRIMAIRE: yearsForLevel('PRIMAIRE'),
    SECONDAIRE: yearsForLevel('SECONDAIRE'),
    LEGACY: yearsForLevel(null),
  }))

  /** Vrai si la base contient au moins une année legacy (migration à proposer). */
  const hasLegacyYears = computed(() => yearsByLevel.value.LEGACY.length > 0)

  /**
   * Année courante d'un niveau — RÈGLE DATE : today ∈ [start,end].
   * Exact-niveau couvrant en priorité, repli global legacy couvrant, sinon null.
   * AUCUN fallback plus récente, AUCUN repli `activeYear`, AUCUN flag `isCurrent`.
   * Vacances/inter-année → null (empty-state UI).
   * `at` injectable en tests (défaut today).
   */
  function getCurrent(level: SchoolLevel, at: Date = new Date()): YearRepartitionResponse | null {
    const t = at instanceof Date && !Number.isNaN(at.getTime()) ? at : new Date();
    const exactCovering = findCoveringYear(
      yearsForLevel(level).filter((y) => (y.status ?? 'active') !== 'closed'),
      t,
    );
    if (exactCovering) return exactCovering;
    const legacyCovering = findCoveringYear(
      yearsByLevel.value.LEGACY.filter((y) => (y.status ?? 'active') !== 'closed'),
      t,
    );
    return legacyCovering;
  }

  /** Courante GLOBALE par date (tous niveaux, ouvertes uniquement) — header + login. */
  function getDateCurrent(at: Date = new Date()): YearRepartitionResponse | null {
    const t = at instanceof Date && !Number.isNaN(at.getTime()) ? at : new Date();
    return findCoveringYear(
      list.value.filter((y) => (y.status ?? 'active') !== 'closed'),
      t,
    );
  }

  /** Année en cours par date (globale) — `null` en vacances/inter-année (empty-state). */
  const dateCurrentYear = computed<YearRepartitionResponse | null>(() => {
    try {
      return getDateCurrent(new Date());
    } catch {
      return null;
    }
  });

  /** Courantes par niveau (repli legacy inclus, voir `getCurrent`). */
  const currentByLevel = computed<Record<SchoolLevel, YearRepartitionResponse | null>>(() => ({
    PRESCOLAIRE: getCurrent('PRESCOLAIRE'),
    PRIMAIRE: getCurrent('PRIMAIRE'),
    SECONDAIRE: getCurrent('SECONDAIRE'),
  }))

  /**
   * Lecture seule PAR NIVEAU : vrai quand aucune courante ouverte pour ce
   * niveau (ni ligne du niveau, ni repli legacy). Le verrou global
   * `isReadOnly` reste l'alias historique (tous niveaux confondus).
   */
  function isReadOnlyFor(level: SchoolLevel): boolean {
    return getCurrent(level) == null
  }

  /** Clôturée par niveau (courante du niveau marquée `closed`, ou verrou). */
  function isClosedFor(level: SchoolLevel): boolean {
    const scoped = yearsForLevel(level)
    if (scoped.some((y) => y.isCurrent && y.status === 'closed')) return true
    return isReadOnlyFor(level)
  }

  /**
   * Années UNIQUES pour le login : 1 entrée par `schoolYear` normalisé.
   * La liste brute contient 1 ligne PAR NIVEAU (préscolaire/primaire/
   * secondaire) → sans déduplication le select login affiche `2025-2026`
   * 3 fois. Tri décroissant, représentant = `isCurrent` en priorité
   * (label « (en cours) » une seule fois). Le niveau reste dans `list`
   * pour l'après-login (`getCurrent(level)`, `yearsByLevel`).
   */
  const distinctSchoolYears = computed<YearRepartitionResponse[]>(() =>
    dedupeYearsBySchoolYear(list.value),
  )

  /** Lignes brutes partageant la même année normalisée (tous niveaux). */
  function yearsForSchoolYear(schoolYear: unknown): YearRepartitionResponse[] {
    const key = normalizeSchoolYearKey(schoolYear)
    if (!key) return []
    return list.value.filter((y) => normalizeSchoolYearKey(y.schoolYear) === key)
  }

  // --- Helpers persistance ---
  function persist(year: YearRepartitionResponse | null) {
    try {
      if (year) localStorage.setItem(YEAR_STORAGE_KEY, JSON.stringify(year))
      else localStorage.removeItem(YEAR_STORAGE_KEY)
    } catch {
      /* stockage indisponible : état mémoire seul */
    }
  }

  /** Valide qu'une année candidate existe dans la liste serveur (m6 : jamais d'écrasement aveugle). */
  function isKnownYear(candidate: YearRepartitionResponse | null, scope: YearRepartitionResponse[]): boolean {
    if (!candidate || typeof candidate !== 'object' || candidate.id == null) return false
    if (scope.length === 0) return true // liste vide : on ne peut pas invalider (fail-open)
    return scope.some((y) => y.id === candidate.id)
  }

  function hydrateStored(): YearRepartitionResponse | null {
    try {
      const raw = localStorage.getItem(YEAR_STORAGE_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw) as YearRepartitionResponse
      if (!parsed || typeof parsed !== 'object' || parsed.id == null) return null
      if (typeof parsed.schoolYear !== 'string' || !/^\d{4}-\d{4}$/.test(parsed.schoolYear.trim())) return null
      return parsed
    } catch {
      return null
    }
  }

  async function tryChannels<T>(channels: Array<{ name: string; args?: unknown[] }>): Promise<T | null> {
    const invoke = getIpc()
    if (!invoke) return null
    for (const ch of channels) {
      try {
        const res = await invoke(ch.name, ...(ch.args ?? []))
        const env = res as IpcEnvelope<T>
        if (env && typeof env === 'object' && 'success' in env) {
          if (env.success) return (env.data ?? null) as T | null
          // `success:false` explicite : canal existant mais échec → on arrête le fallback ?
          // Non : on continue, un alias peut réussir (ex. year:list inconnu → yearRepartition:getAll).
          continue
        }
        if (res !== undefined && res !== null) return res as T
      } catch {
        continue
      }
    }
    return null
  }

  // --- Actions ---
  /**
   * Charge la liste des années (m7 : point d'entrée unique — `student-filter` et
   * `PaymentManagement` doivent passer par ici, plus d'invoke `year:*` en direct).
   * Canal canonique `yearRepartition:getAll` en premier, alias V3 en repli.
   */
  async function fetchList(): Promise<YearRepartitionResponse[]> {
    const invoke = getIpc()
    if (!invoke) return list.value
    loading.value = true
    try {
      for (const channel of ['yearRepartition:getAll', 'year:list', 'year:getAll']) {
        try {
          const res = await invoke(channel)
          const env = res as IpcEnvelope<unknown>
          if (env && typeof env === 'object' && 'success' in env && !env.success) continue
          const items = unwrapList(res)
          // Le canal canonique `yearRepartition:getAll` fait foi même vide ;
          // les alias V3 ne sont acceptés que non vides (fallback suivant sinon).
          if (items.length > 0 || channel === 'yearRepartition:getAll') {
            list.value = items
            return items
          }
        } catch {
          continue
        }
      }
      return list.value
    } finally {
      loading.value = false
    }
  }

  /**
   * Année courante côté serveur (`year:getCurrent` → `yearRepartition:getCurrent`).
   * Avec `level`, le niveau est transmis au backend (scope par niveau,
   * repli global côté serveur) ; sans niveau : comportement historique.
   */
  async function fetchCurrent(level?: SchoolLevel): Promise<YearRepartitionResponse | null> {
    const invoke = getIpc()
    if (invoke && level) {
      for (const channel of ['yearRepartition:getCurrent', 'year:getCurrent']) {
        try {
          const res = await invoke(channel, level)
          const env = res as IpcEnvelope<YearRepartitionResponse>
          if (env && typeof env === 'object' && 'success' in env) {
            if (env.success && env.data) return env.data as YearRepartitionResponse
            continue
          }
          if (res) return res as YearRepartitionResponse
        } catch {
          continue
        }
      }
    }
    const current = await tryChannels<YearRepartitionResponse>([
      { name: 'year:getCurrent' },
      { name: 'yearRepartition:getCurrent' },
    ])
    const global = unwrapOne<YearRepartitionResponse>(current) as YearRepartitionResponse | null
    if (!level || !global) return global
    // Repli mémoire : préfère la courante du niveau déjà listée.
    return getCurrent(level) ?? global
  }

  /**
   * Initialise le store après login : liste + année active.
   *
   * @param defaultYear - Année choisie au login (prioritaire). `null` = init serveur seule.
   */
  async function init(defaultYear?: YearRepartitionResponse | null): Promise<void> {
    // m6 : fail-open total — aucun rejet IPC ne doit empêcher le shell de démarrer.
    try {
      await fetchList().catch(() => undefined)
    } catch {
      /* fail-open : liste conservée en l'état */
    }
    if (defaultYear?.id != null) {
      // Choix explicite du login (déjà validé via setActiveYear par l'appelant).
      activeYear.value = defaultYear
      persist(defaultYear)
    } else {
      // m6 : hydrateStored validé contre la liste serveur avant tout écrasement.
      const stored = hydrateStored()
      if (stored && isKnownYear(stored, list.value)) activeYear.value = stored
    }
    // Réconcilie avec le serveur : le flag `isCurrent` fait foi, mais validé.
    try {
      const serverCurrent = await fetchCurrent().catch(() => null)
      if (serverCurrent?.id != null && isKnownYear(serverCurrent, list.value)) {
        const full = list.value.find((y) => y.id === serverCurrent.id) ?? serverCurrent
        // Ne pas écraser un choix explicite de login sans validation serveur.
        if (!defaultYear) {
          activeYear.value = full
          persist(full)
        }
      } else if (!activeYear.value) {
        const flagged = list.value.find((y) => y.isCurrent) ?? null
        if (flagged) {
          activeYear.value = flagged
          persist(flagged)
        }
      }
    } catch {
      /* fail-open : on garde l'état local validé */
    }
    initialized.value = true
  }

  /**
   * ANNÉE AFFICHÉE / ACTIVE (navigation manuelle, consultation) — LECTURE PURE.
   * Autorise TOUTE année existante (open ou closed), même hors plage date,
   * même passée : la consultation 2025-2026 (634 élèves/payments) ne doit
   * jamais lever YEAR_OUT_OF_RANGE. Aucun toast d'erreur ici.
   * - closed → lecture seule (les écritures restent refusées côté backend
   *   via `yearGuard.requireYearWritable` → YEAR_CLOSED).
   * - Le badge « En cours » reste PAR DATE (`findCoveringYear`, today ∈
   *   [start,end]) dans `dashbord-menu` / `LoginView`, jamais via ce setter.
   * Ne promeut JAMAIS `isCurrent` serveur (voir `promoteToCurrent`).
   *
   * @param yearId - Identifiant de l'année à afficher.
   * @throws {Error} `YEAR_NOT_FOUND` si l'année est inconnue de `list`.
   */
  async function setViewYear(yearId: number): Promise<YearRepartitionResponse> {
    if (list.value.length === 0) {
      try {
        await fetchList()
      } catch {
        /* best-effort : on cherche quand même dans le cache mémoire */
      }
    }
    const year = list.value.find((y) => y.id === yearId) ?? null
    if (!year) throw new Error(`YEAR_NOT_FOUND: année #${yearId} inconnue (consultation impossible)`)
    activeYear.value = year
    persist(year)
    return year
  }

  /**
   * Fixe l'année active — SÉMANTIQUE VIEW (consultation manuelle).
   * Alias historique de `setViewYear` : autorise toute année existante
   * (open ou closed, lecture seule si closed), SANS refus YEAR_OUT_OF_RANGE.
   * Réservé au login (`LoginView`), à la gouvernance admin
   * (`YearRepartitionView` → bouton « Consulter ») et à la resynchro
   * post-promotion. Ne touche jamais `isCurrent` serveur.
   *
   * @param yearId - Identifiant de l'année cible.
   * @throws {Error} `YEAR_NOT_FOUND` si inconnue (pas de toast, l'appelant gère).
   */
  async function setActiveYear(yearId: number): Promise<YearRepartitionResponse> {
    return setViewYear(yearId)
  }

  /**
   * PROMOUVOIR en année en cours — GOUVERNANCE ADMIN UNIQUEMENT
   * (`YearRepartitionView` → `yearRepartition:setCurrent`).
   * Garde la règle date : refuse hors plage (today ∉ [start,end]) avec
   * YEAR_OUT_OF_RANGE + message clair, et les clôturées avec YEAR_CLOSED.
   *
   * @param yearId - Identifiant de l'année à promouvoir.
   * @throws {Error} `YEAR_CLOSED` si l'année est clôturée (toast déjà affiché).
   * @throws {Error} `YEAR_OUT_OF_RANGE` si today ∉ [start,end] (toast déjà affiché).
   */
  async function promoteToCurrent(yearId: number): Promise<YearRepartitionResponse> {
    const invoke = getIpc()
    if (!invoke) throw new Error('IPC indisponible : promotion d’année impossible')
    loading.value = true
    try {
      const attempts: Array<{ name: string; args: unknown[] }> = [
        { name: 'yearRepartition:setCurrent', args: [yearId] },
        { name: 'year:switch', args: [{ yearId }] },
        { name: 'year:switch', args: [yearId] },
      ]
      let lastError: unknown = null
      for (const ch of attempts) {
        try {
          const res = (await invoke(ch.name, ...ch.args)) as IpcEnvelope<YearRepartitionResponse>
          if (res && typeof res === 'object' && 'success' in res) {
            if (res.success && res.data) {
              activeYear.value = res.data
              persist(res.data)
              return res.data
            }
            lastError = new Error(res.message || res.error || `Échec ${ch.name}`)
            if (isClosedError(lastError) || String(res.code ?? '').includes(YEAR_CLOSED_CODE)) {
              ElMessage.error('Année clôturée — promotion en cours refusée (lecture seule).')
              throw lastError
            }
            if (isOutOfRangeError(lastError) || String(res.code ?? '').includes(YEAR_OUT_OF_RANGE_CODE)) {
              ElMessage.error('Année hors plage à cette date — promotion en cours refusée (YEAR_OUT_OF_RANGE) : seule l’année couvrant aujourd’hui peut être définie en cours. Utilisez « Consulter » pour afficher une année passée en lecture.')
              throw lastError
            }
            continue
          }
          if (res) {
            const year = res as unknown as YearRepartitionResponse
            if (year && (year as { id?: number }).id != null) {
              activeYear.value = year
              persist(year)
              return year
            }
          }
        } catch (err) {
          if (isClosedError(err)) {
            ElMessage.error('Année clôturée — promotion en cours refusée (lecture seule).')
            throw err
          }
          if (isOutOfRangeError(err)) {
            ElMessage.error('Année hors plage à cette date — promotion en cours refusée (YEAR_OUT_OF_RANGE) : seule l’année couvrant aujourd’hui peut être définie en cours. Utilisez « Consulter » pour afficher une année passée en lecture.')
            throw err
          }
          lastError = err
          // Canal inconnu côté backend → on essaie l'alias suivant.
          continue
        }
      }
      throw lastError instanceof Error ? lastError : new Error('Promotion d’année impossible')
    } finally {
      loading.value = false
    }
  }

  /** Libellé N+1 (ex. `2024-2025` → `2025-2026`), `null` si incalculable. */
  function nextSchoolYearLabel(from?: string): string | null {
    const base = from ?? currentSchoolYear.value
    const m = /^(\d{4})-(\d{4})$/.exec(base.trim())
    if (!m) return null
    const a = Number(m[1]) + 1
    const b = Number(m[2]) + 1
    return `${a}-${b}`
  }

  function clear() {
    activeYear.value = null
    list.value = []
    initialized.value = false
    persist(null)
  }

  /**
   * Resynchronise après clôture / création : `getCurrent` serveur fait foi.
   * - serveur null → lecture seule globale (`activeYear = null`).
   * - serveur ouvert → année active mise à jour (levée du verrou).
   */
  async function refreshAfterClose(): Promise<void> {
    try {
      const serverCurrent = await fetchCurrent().catch(() => null)
      if (serverCurrent?.id != null && serverCurrent.status !== 'closed') {
        const full = list.value.find((y) => y.id === serverCurrent.id) ?? serverCurrent
        activeYear.value = full
        persist(full)
      } else {
        activeYear.value = null
        persist(null)
      }
    } catch {
      /* fail-open */
    }
  }

  return {
    activeYear,
    list,
    loading,
    initialized,
    activeYearId,
    currentSchoolYear,
    isClosed,
    isCurrent,
    isReadOnly,
    writeLocked,
    // --- 3 niveaux ---
    levels: SCHOOL_LEVELS,
    yearsByLevel,
    currentByLevel,
    hasLegacyYears,
    levelOf,
    yearsForLevel,
    getCurrent,
    getDateCurrent,
    dateCurrentYear,
    isReadOnlyFor,
    isClosedFor,
    // --- login : années uniques (1 par schoolYear) ---
    distinctSchoolYears,
    yearsForSchoolYear,
    fetchList,
    fetchCurrent,
    init,
    setActiveYear,
    setViewYear,
    promoteToCurrent,
    nextSchoolYearLabel,
    clear,
    refreshAfterClose,
  }
})
