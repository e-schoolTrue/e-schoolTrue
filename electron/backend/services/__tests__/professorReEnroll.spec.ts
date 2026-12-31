import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-prof-reenroll') },
}))

vi.mock('typeorm', async () => {
  const actual: any = await vi.importActual('typeorm')
  return { ...actual, In: (ids: any[]) => ids }
})

vi.mock('#electron/backend/lib/session', () => ({
  getCurrentSupabaseUserId: vi.fn(() => 'user-test-123'),
  setCurrentSupabaseUserId: vi.fn(),
  getCurrentSchemaName: vi.fn(() => null),
  setCurrentSchemaName: vi.fn(),
}))

vi.mock('#electron/backend/services/fileService', () => ({
  FileService: vi.fn().mockImplementation(() => ({
    saveFile: vi.fn(async (data: any) => ({ id: 999, name: data.name, type: data.type })),
  })),
}))

vi.mock('#electron/backend/services/dashboardService', () => ({
  DashboardService: vi.fn().mockImplementation(() => ({
    getStats: vi.fn(async () => ({ success: true, data: {} })),
  })),
}))

vi.mock('#electron/backend/services/schoolService', () => ({
  SchoolService: vi.fn().mockImplementation(() => ({
    getSchool: vi.fn(async () => ({ success: true, data: { name: 'Ecole Test', id: 1 } })),
  })),
}))

import { ProfessorService } from '../professorService'
import { AppDataSource } from '../../../data-source'

/**
 * QA — réinscription profs manuelle (jamais auto).
 *
 * Couvre :
 * - reEnrollProfessor clone l'affectation N-1 vers l'année cible explicite
 * - 2e appel même année → already:true, aucun save supplémentaire (idempotent)
 * - année clôturée → YEAR_CLOSED, save jamais appelé
 * - année invalide → INVALID_SCHOOL_YEAR
 * - professeur inconnu → NOT_FOUND
 * - sans historique ni explicite → NO_TEACHING_HISTORY
 * - batchReEnrollProfessors : bilan {ok, failed}, continue sur échec
 */
describe('ProfessorService — réinscription manuelle (reEnrollProfessor)', () => {
  const day = 86_400_000
  const now = Date.now()
  const coveringPeriods = [{ name: 'T1', start: new Date(now - 60 * day), end: new Date(now + 200 * day) }]
  const pastPeriods = [{ name: 'T1', start: new Date(now - 700 * day), end: new Date(now - 400 * day) }]

  let yearRows: any[]
  let professors: Map<number, any>
  let teachings: any[]
  let teachingSaveCount: number
  let mockProfessorRepo: any
  let mockTeachingRepo: any
  let mockGradeRepo: any
  let mockCourseRepo: any
  let mockYearRepo: any

  const sourceTeaching = () => ({
    id: 10,
    teachingType: 'CLASS_TEACHER',
    schoolType: 'PRIMARY',
    schoolYear: '2025-2026',
    class: { id: 1, name: 'CP' },
    course: undefined,
    grades: undefined,
    gradeIds: undefined,
    gradeNames: undefined,
    professor: { id: 7 },
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    yearRows = [
      { id: 1, schoolYear: '2025-2026', periodConfigurations: pastPeriods, isCurrent: false, status: 'active', closedAt: null },
      { id: 2, schoolYear: '2026-2027', periodConfigurations: coveringPeriods, isCurrent: true, status: 'active', closedAt: null },
    ]
    professors = new Map<number, any>([
      [7, { id: 7, firstname: 'Mamadou', lastname: 'Bah', teaching: [sourceTeaching()] }],
      [8, { id: 8, firstname: 'Awa', lastname: 'Diallo', teaching: [] }],
    ])
    teachings = [{ ...sourceTeaching() }]
    teachingSaveCount = 0

    mockProfessorRepo = {
      findOne: vi.fn(async ({ where }: any) => professors.get(where?.id) ?? null),
    }
    mockTeachingRepo = {
      save: vi.fn(async (e: any) => {
        teachingSaveCount += 1
        const saved = { ...e, id: 100 + teachingSaveCount }
        teachings.push(saved)
        const prof = professors.get(e?.professor?.id)
        if (prof) prof.teaching = [...(prof.teaching ?? []), saved]
        return saved
      }),
      create: vi.fn((x: any) => ({ ...x })),
    }
    mockGradeRepo = {
      findOne: vi.fn(async ({ where }: any) => (where?.id === 1 ? { id: 1, name: 'CP' } : null)),
      find: vi.fn(async () => []),
    }
    mockCourseRepo = {
      findOne: vi.fn(async () => null),
      find: vi.fn(async () => []),
    }
    mockYearRepo = {
      findOne: vi.fn(async ({ where }: any) => {
        if (where?.schoolYear) return yearRows.find((y) => y.schoolYear === where.schoolYear) ?? null
        if (where?.isCurrent === true) return yearRows.find((y) => y.isCurrent) ?? null
        return null
      }),
      find: vi.fn(async () => [...yearRows]),
    }
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue({
      isInitialized: true,
      getRepository: vi.fn((entity: any) => {
        const n = entity?.name ?? ''
        if (n === 'ProfessorEntity') return mockProfessorRepo
        if (n === 'TeachingAssignmentEntity') return mockTeachingRepo
        if (n === 'GradeEntity') return mockGradeRepo
        if (n === 'CourseEntity') return mockCourseRepo
        if (n === 'YearRepartitionEntity') return mockYearRepo
        return { findOne: vi.fn(async () => null), find: vi.fn(async () => []) } as any
      }),
    } as any)
    vi.spyOn(AppDataSource, 'initialize').mockResolvedValue({} as any)
  })

  afterEach(() => {
    // Ne jamais restore : cela détruirait les implémentations des mocks de
    // module (DashboardService et al.) pour les tests suivants.
    vi.clearAllMocks()
  })

  it('clone N-1 vers N : 1 save, schoolYear cible, already:false', async () => {
    const svc = new ProfessorService()
    const r: any = await svc.reEnrollProfessor(7, { schoolYear: '2026-2027' })
    expect(r.success).toBe(true)
    expect(r.data?.already).toBe(false)
    expect(teachingSaveCount).toBe(1)
    const created = teachings[teachings.length - 1]
    expect(created.schoolYear).toBe('2026-2027')
    expect(created.teachingType).toBe('CLASS_TEACHER')
    expect(r.message).toMatch(/2026-2027/)
  })

  it('idempotent : 2e appel même année → already:true, save inchangé', async () => {
    const svc = new ProfessorService()
    const r1: any = await svc.reEnrollProfessor(7, { schoolYear: '2026-2027', targetSchoolYear: '2026-2027' })
    const r2: any = await svc.reEnrollProfessor(7, { schoolYear: '2026-2027' })
    expect(r1.success).toBe(true)
    expect(r2.success).toBe(true)
    expect(r2.data?.already).toBe(true)
    expect(teachingSaveCount).toBe(1)
  })

  it('année clôturée → YEAR_CLOSED, save jamais appelé', async () => {
    yearRows.find((y) => y.schoolYear === '2026-2027')!.status = 'closed'
    const svc = new ProfessorService()
    const r: any = await svc.reEnrollProfessor(7, { schoolYear: '2026-2027' })
    expect(r.success).toBe(false)
    expect(String(r.error ?? '')).toMatch(/YEAR_CLOSED/)
    expect(teachingSaveCount).toBe(0)
  })

  it('année invalide → INVALID_SCHOOL_YEAR', async () => {
    const svc = new ProfessorService()
    const r: any = await svc.reEnrollProfessor(7, { schoolYear: 'nonsense' })
    expect(r.success).toBe(false)
    expect(r.error).toBe('INVALID_SCHOOL_YEAR')
    expect(teachingSaveCount).toBe(0)
  })

  it('professeur inconnu → NOT_FOUND', async () => {
    const svc = new ProfessorService()
    const r: any = await svc.reEnrollProfessor(4242, { schoolYear: '2026-2027' })
    expect(r.success).toBe(false)
    expect(r.error).toBe('NOT_FOUND')
  })

  it('sans historique ni explicite → NO_TEACHING_HISTORY', async () => {
    const svc = new ProfessorService()
    const r: any = await svc.reEnrollProfessor(8, { schoolYear: '2026-2027' })
    expect(r.success).toBe(false)
    expect(r.error).toBe('NO_TEACHING_HISTORY')
    expect(teachingSaveCount).toBe(0)
  })

  it('batch : bilan ok/failed, continue sur échec', async () => {
    const svc = new ProfessorService()
    const r: any = await svc.batchReEnrollProfessors([7, 4242, 8], { schoolYear: '2026-2027' })
    expect(r.success).toBe(false)
    expect(r.error).toBe('BATCH_PARTIAL')
    expect(r.data?.ok).toBe(1)
    expect(r.data?.failed).toBe(2)
    expect(teachingSaveCount).toBe(1)
  })
})
