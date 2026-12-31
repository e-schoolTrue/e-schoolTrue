import { describe, expect, it, vi, beforeEach } from 'vitest'
import {
  fetchLiveImputationOrder,
  imputationOrderLabel,
  normalizeGradeId,
  normalizeImputationOrder,
} from '@/composables/useImputationOrder'
import { buildCasyMonthlyGrid, monthlyHeadingFor } from '@/utils/receiptCasy'

function mockConfigs(
  rows: Array<{ gradeId?: unknown; isDefault?: boolean; monthlyConfig?: { paymentImputationOrder?: unknown } }>,
  capture?: { payload?: unknown },
) {
  const w = window as unknown as { ipcRenderer?: { invoke: (...a: unknown[]) => Promise<unknown> } }
  w.ipcRenderer = {
    invoke: vi.fn(async (_channel: unknown, payload: unknown) => {
      if (capture) capture.payload = payload
      return { success: true, data: rows }
    }),
  }
}

describe('imputation — gel par classe + année (non-régression bug 12ème)', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    const w = window as unknown as { ipcRenderer?: unknown }
    delete w.ipcRenderer
  })

  it('normalizeGradeId rejette "", null, NaN, 0 (évite Number("")===0)', () => {
    expect(normalizeGradeId(undefined)).toBeUndefined()
    expect(normalizeGradeId(null)).toBeUndefined()
    expect(normalizeGradeId('')).toBeUndefined()
    expect(normalizeGradeId('   ')).toBeUndefined()
    expect(normalizeGradeId(NaN)).toBeUndefined()
    expect(normalizeGradeId(0)).toBeUndefined()
    expect(normalizeGradeId(12)).toBe(12)
    expect(normalizeGradeId('12')).toBe(12)
  })

  it('Maths (LAST_FIRST) vs Expérimentales (FIRST_FIRST) : le grade décide, pas le défaut', async () => {
    mockConfigs([
      { gradeId: 1, monthlyConfig: { paymentImputationOrder: 'FIRST_FIRST' } },
      { gradeId: 2, monthlyConfig: { paymentImputationOrder: 'LAST_FIRST' } },
    ])
    // gradeId string vs number : doivent matcher (Number("2")===2).
    expect(await fetchLiveImputationOrder('2')).toBe('LAST_FIRST')
    expect(await fetchLiveImputationOrder(1)).toBe('FIRST_FIRST')
  })

  it('gradeId absent → défaut (pas la 1re config au hasard) ; schoolYear transmise au backend', async () => {
    const capture: { payload?: unknown } = {}
    mockConfigs(
      [
        { gradeId: 1, monthlyConfig: { paymentImputationOrder: 'LAST_FIRST' } },
        { gradeId: 9, isDefault: true, monthlyConfig: { paymentImputationOrder: 'FIRST_FIRST' } },
      ],
      capture,
    )
    expect(await fetchLiveImputationOrder(undefined, '2025-2026')).toBe('FIRST_FIRST')
    expect(capture.payload).toMatchObject({ schoolYear: '2025-2026' })
  })

  it('reçu Expérimentales (Premier) Oct→Juin = correct ; Maths (Dernier) Juin, Oct→Mai', async () => {
    // La chaîne vide n'est pas un figé : le reçu doit retomber sur le live par classe.
    const rawOrder = ''
    const hasFrozen = rawOrder != null && String(rawOrder).trim() !== ''
    expect(hasFrozen).toBe(false)
    expect(normalizeImputationOrder(rawOrder)).toBe('FIRST_FIRST')

    mockConfigs([{ gradeId: 2, monthlyConfig: { paymentImputationOrder: 'LAST_FIRST' } }])
    // Élève de Maths (grade 2) sans snapshot → live LAST_FIRST.
    expect(await fetchLiveImputationOrder(2, '2025-2026')).toBe('LAST_FIRST')
  })
})

describe('option A — historique NULL suit le live (Maths 2026-2027 LAST_FIRST)', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    const w = window as unknown as { ipcRenderer?: unknown }
    delete w.ipcRenderer
  })

  function hasFrozenFor(rawOrder: unknown): boolean {
    // Parité useReceipt.load : "" / null / undefined = non figé.
    return rawOrder != null && String(rawOrder).trim() !== ''
  }

  it('reçu NULL + custom LAST_FIRST (grade 27 / 2026-2027) → affiche Dernier (Juin premier, "Juin, Octobre à Mai")', async () => {
    expect(hasFrozenFor(null)).toBe(false)
    expect(hasFrozenFor(undefined)).toBe(false)
    expect(hasFrozenFor('')).toBe(false)
    const capture: { payload?: unknown } = {}
    mockConfigs(
      [{ gradeId: 27, monthlyConfig: { paymentImputationOrder: 'LAST_FIRST' } }],
      capture,
    )
    // gradeId number + année du reçu (jamais appel sans args).
    const live = await fetchLiveImputationOrder(27, '2026-2027')
    expect(live).toBe('LAST_FIRST')
    expect(capture.payload).toMatchObject({ schoolYear: '2026-2027' })
    expect(imputationOrderLabel(live)).toContain('Dernier')
    const grid = buildCasyMonthlyGrid(90_000, 10_000, undefined, live)
    expect(grid[0].mois).toBe('Juin')
    expect(monthlyHeadingFor(grid.map((r) => r.mois))).toBe('Paiement mensuel — Juin, Octobre à Mai')
  })

  it('reçu NULL + custom FIRST_FIRST → affiche Premier (Octobre premier, "Octobre à Juin")', async () => {
    mockConfigs([{ gradeId: 27, monthlyConfig: { paymentImputationOrder: 'FIRST_FIRST' } }])
    const live = await fetchLiveImputationOrder(27, '2026-2027')
    expect(live).toBe('FIRST_FIRST')
    const grid = buildCasyMonthlyGrid(90_000, 10_000, undefined, live)
    expect(grid[0].mois).toBe('Octobre')
    expect(monthlyHeadingFor(grid.map((r) => r.mois))).toBe('Paiement mensuel — Octobre à Juin')
  })

  it('gradeId string/number équivalents + année toujours transmise', async () => {
    const capture: { payload?: unknown } = {}
    mockConfigs(
      [{ gradeId: 27, monthlyConfig: { paymentImputationOrder: 'LAST_FIRST' } }],
      capture,
    )
    expect(await fetchLiveImputationOrder('27', '2026-2027')).toBe('LAST_FIRST')
    expect(await fetchLiveImputationOrder(27, '2026-2027')).toBe('LAST_FIRST')
    expect(capture.payload).toMatchObject({ schoolYear: '2026-2027' })
  })

  it('échec IPC → repli explicite FIRST_FIRST (pas de figé silencieux, liste vide loggée)', async () => {
    const w = window as unknown as { ipcRenderer?: { invoke: (...a: unknown[]) => Promise<unknown> } }
    w.ipcRenderer = { invoke: vi.fn(async () => ({ success: false, data: null })) }
    const live = await fetchLiveImputationOrder(27, '2026-2027')
    expect(live).toBe('FIRST_FIRST')
  })
})
