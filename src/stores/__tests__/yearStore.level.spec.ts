import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useYearStore } from '@/stores/yearStore'

vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

const coveringPrim = [{ name: 'Année', start: new Date('2025-09-01'), end: new Date('2026-06-30') }]
const coveringSecLater = [{ name: 'Année', start: new Date('2025-11-01'), end: new Date('2026-07-31') }]
const coveringLegacy = [{ name: 'Année', start: new Date('2023-09-01'), end: new Date('2024-06-30') }]

const yPrim = {
  id: 10, schoolYear: '2025-2026', level: 'PRIMAIRE', isCurrent: false, status: 'active' as const,
  periodConfigurations: coveringPrim, created_at: '', updated_at: '',
}
const ySec = {
  id: 11, schoolYear: '2025-2026', level: 'SECONDAIRE', isCurrent: false, status: 'active' as const,
  periodConfigurations: coveringSecLater, created_at: '', updated_at: '',
}
const yLegacy = {
  id: 2, schoolYear: '2023-2024',
  periodConfigurations: coveringLegacy, isCurrent: false, status: 'closed' as const,
  created_at: '', updated_at: '',
}

/**
 * yearStore 3 niveaux — RÈGLE DATE : `getCurrent(level, at)` = today ∈ [start,end].
 * - Couvrante du niveau prioritaire, repli legacy couvrant, sinon null.
 * - AUCUN fallback flag/isCurrent, AUCUN fallback plus récente.
 * - Verrou par niveau indépendant du verrou global.
 */
describe('yearStore 3 niveaux', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.clearAllMocks()
    delete (window as any).ipcRenderer
  })

  afterEach(() => {
    delete (window as any).ipcRenderer
  })

  it('getCurrent(level) retourne la couvrante par date du niveau', () => {
    const store = useYearStore()
    store.list = [{ ...yPrim }, { ...ySec }] as any
    const at = new Date('2025-10-15T12:00:00')
    // PRIMAIRE couvre (01/09 → 30/06), SECONDAIRE démarre 01/11 → null.
    expect(store.getCurrent('PRIMAIRE', at)?.id).toBe(10)
    expect(store.getCurrent('SECONDAIRE', at)).toBeNull()
    expect(store.isReadOnlyFor('PRIMAIRE')).toBe(true) // today réel hors plage test → verrou (date du jour)
    // Vérification date-injectée via getCurrent uniquement (isReadOnlyFor utilise today).
  })

  it('repli legacy : année globale ouverte couvrant today visible de tous les niveaux', () => {
    const store = useYearStore()
    const openLegacy = { ...yLegacy, status: 'active' as const, isCurrent: false }
    store.list = [openLegacy] as any
    const at = new Date('2023-10-15T12:00:00')
    expect(store.getCurrent('PRIMAIRE', at)?.id).toBe(2)
    expect(store.getCurrent('SECONDAIRE', at)?.id).toBe(2)
    expect(store.hasLegacyYears).toBe(true)
  })

  it('hors plage → null (vacances/inter-année, aucun fallback)', () => {
    const store = useYearStore()
    store.list = [{ ...yPrim }, { ...ySec }] as any
    const at = new Date('2025-08-15T12:00:00')
    expect(store.getCurrent('PRIMAIRE', at)).toBeNull()
    expect(store.getCurrent('SECONDAIRE', at)).toBeNull()
  })

  it('yearsByLevel regroupe + isole LEGACY', () => {
    const store = useYearStore()
    store.list = [{ ...yPrim }, { ...ySec }, { ...yLegacy }] as any
    expect(store.yearsByLevel.PRIMAIRE).toHaveLength(1)
    expect(store.yearsByLevel.SECONDAIRE).toHaveLength(1)
    expect(store.yearsByLevel.PRESCOLAIRE).toHaveLength(0)
    expect(store.yearsByLevel.LEGACY).toHaveLength(1)
  })

  it('fetchCurrent(level) transmet le niveau au backend', async () => {
    const invoke = vi.fn(async (channel: string, level?: unknown) => {
      if (channel === 'yearRepartition:getCurrent') {
        expect(level).toBe('SECONDAIRE')
        return { success: true, data: { ...ySec, isCurrent: true } }
      }
      return { success: false, error: 'X', message: 'ko' }
    })
    ;(window as any).ipcRenderer = { invoke }
    const store = useYearStore()
    const cur = await store.fetchCurrent('SECONDAIRE')
    expect(cur?.level).toBe('SECONDAIRE')
    expect(invoke).toHaveBeenCalledWith('yearRepartition:getCurrent', 'SECONDAIRE')
  })
})
