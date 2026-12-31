import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import ElementPlus, { ElMessageBox } from 'element-plus'
import ReEnrollmentProfView from '@/views/professor/ReEnrollmentProfView.vue'

const mockPush = vi.fn()

vi.mock('vue-router', async () => {
  const actual = await vi.importActual<typeof import('vue-router')>('vue-router')
  return { ...actual, useRouter: () => ({ push: mockPush }) }
})

// Années couvrant "today" : cible 2026-2027, source N-1 2025-2026.
const day = 86_400_000
const now = Date.now()
const mockYears = [
  {
    id: 1,
    schoolYear: '2025-2026',
    periodConfigurations: [{ name: 'T1', start: new Date(now - 700 * day), end: new Date(now - 400 * day) }],
    isCurrent: false,
    status: 'active',
  },
  {
    id: 2,
    schoolYear: '2026-2027',
    periodConfigurations: [{ name: 'T1', start: new Date(now - 60 * day), end: new Date(now + 200 * day) }],
    isCurrent: true,
    status: 'active',
  },
]

vi.mock('@/stores/yearStore', () => ({
  useYearStore: () => ({
    fetchList: vi.fn(async () => mockYears),
    list: mockYears,
    currentSchoolYear: '2026-2027',
    isClosed: false,
  }),
}))

const profPending = {
  id: 7,
  firstname: 'Mamadou',
  lastname: 'Bah',
  matricule: 'PRF-001',
  teaching: [
    { id: 10, schoolType: 'PRIMARY', schoolYear: '2025-2026', class: { id: 1, name: 'CP' } },
  ],
}
const profDone = {
  id: 8,
  firstname: 'Awa',
  lastname: 'Diallo',
  matricule: 'PRF-002',
  teaching: [
    { id: 11, schoolType: 'SECONDARY', schoolYear: '2025-2026', course: { id: 1, name: 'Maths' }, gradeIds: '5' },
    { id: 12, schoolType: 'SECONDARY', schoolYear: '2026-2027', course: { id: 1, name: 'Maths' }, gradeIds: '5' },
  ],
}
const profNeverAssigned = {
  id: 9,
  firstname: 'Sans',
  lastname: 'Affectation',
  matricule: 'PRF-003',
  teaching: [],
}

const mockInvoke = vi.fn()

function setupIpcMock() {
  Object.defineProperty(window, 'ipcRenderer', {
    value: { invoke: mockInvoke, send: vi.fn(), on: vi.fn(), off: vi.fn(), removeListener: vi.fn(), removeAllListeners: vi.fn() },
    writable: true,
    configurable: true,
  })
}

function defaultInvoke(channel: string, payload?: unknown) {
  if (channel === 'professor:all') {
    const sy = (payload as { schoolYear?: string } | undefined)?.schoolYear
    if (sy === '2026-2027') return Promise.resolve({ success: true, data: [profDone] })
    return Promise.resolve({ success: true, data: [profPending, profDone, profNeverAssigned] })
  }
  if (channel === 'professor:reEnroll') {
    return Promise.resolve({ success: true, data: { already: false }, message: 'ok', error: null })
  }
  if (channel === 'professor:reEnrollBatch') {
    return Promise.resolve({ success: true, data: { ok: 1, failed: 0, results: [] }, message: 'ok', error: null })
  }
  return Promise.resolve({ success: true, data: null })
}

async function mountView() {
  setupIpcMock()
  ;(window as unknown as { ipcRenderer: unknown }).ipcRenderer = { invoke: mockInvoke }
  const wrapper = mount(ReEnrollmentProfView, {
    global: { plugins: [ElementPlus], stubs: { 'el-icon': true } },
  })
  await flushPromises()
  await nextTick()
  await nextTick()
  return wrapper
}

describe('ReEnrollmentProfView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInvoke.mockImplementation(defaultInvoke)
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue(undefined as unknown as never)
  })
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('charge le vivier : pending + done affichés par défaut, jamais-affecté exclu', async () => {
    const wrapper = await mountView()
    const channels = mockInvoke.mock.calls.map((c) => c[0] as string)
    expect(channels).toContain('professor:all')
    // Scopé cible pour le test already (même filtre que le dashboard).
    expect(mockInvoke).toHaveBeenCalledWith('professor:all', { schoolYear: '2026-2027' })
    const text = wrapper.text()
    expect(text).toContain('Mamadou')
    expect(text).toContain('Awa')
    expect(text).not.toContain('Sans')
    expect(text).toContain('2025-2026 → 2026-2027')
  })

  it('filtre audit pending/done : isole le vivier puis les déjà réinscrits', async () => {
    const wrapper = await mountView()
    const selects = wrapper.findAllComponents({ name: 'ElSelect' })
    // 2e select = statut (1er = type).
    const statusSelect = selects[1]
    await statusSelect.setValue('pending')
    await nextTick()
    expect(wrapper.text()).toContain('Mamadou')
    expect(wrapper.text()).not.toContain('Awa')
    await statusSelect.setValue('done')
    await nextTick()
    expect(wrapper.text()).toContain('Awa')
    expect(wrapper.text()).not.toContain('Mamadou')
  })

  it('réinscription unitaire : confirm puis professor:reEnroll avec année cible', async () => {
    const wrapper = await mountView()
    const buttons = wrapper.findAll('button')
    const reEnrollBtn = buttons.find((b) => b.text() === 'Réinscrire')
    expect(reEnrollBtn).toBeTruthy()
    await reEnrollBtn!.trigger('click')
    await flushPromises()
    expect(ElMessageBox.confirm).toHaveBeenCalled()
    expect(mockInvoke).toHaveBeenCalledWith(
      'professor:reEnroll',
      expect.objectContaining({ professorId: 7, schoolYear: '2026-2027', targetSchoolYear: '2026-2027' }),
    )
  })
})
