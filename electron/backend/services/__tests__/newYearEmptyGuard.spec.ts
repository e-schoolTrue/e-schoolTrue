import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-uploads') },
}))

import { StudentService } from '../studentService'
import { YearRepartitionService } from '../yearService'
import { AppDataSource } from '../../../data-source'
import { StudentEntity } from '../../entities/students'
import { FileService } from '../fileService'
import { SchoolService } from '../schoolService'
import { PaymentService } from '../paymentService'
import { DashboardService } from '../dashboardService'

/**
 * Garde année nouvelle vide :
 * - clone N→N+1 ne copie jamais d'élèves (sanctuaire FORBIDDEN) ;
 * - aucun chemin auto ne remplit N+1 : seul reEnroll manuel (UPDATE explicite) ;
 * - createStudent défaut = année courante canonique, jamais NULL, refus si clôturée ;
 * - updateStudent grade sans schoolYear explicite conserve l'année porteuse
 *   (pas de bascule silencieuse vers la courante).
 */
describe('Garde année nouvelle vide (pas d\'auto-inscription)', () => {
  let service: StudentService
  let mockStudentRepo: any
  let mockGradeRepo: any
  let mockYearRepo: any
  let mockDataSource: any
  let auditRecord: any

  const yearsOpen = [
    { id: 1, schoolYear: '2025-2026', isCurrent: false, status: 'active', level: null, periodConfigurations: [{ name: 'Année', start: new Date('2025-09-01'), end: new Date('2026-06-30') }] },
    { id: 2, schoolYear: '2026-2027', isCurrent: true, status: 'active', level: null, periodConfigurations: [{ name: 'Année', start: new Date('2026-09-01'), end: new Date('2027-06-30') }] },
  ]

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})

    mockStudentRepo = {
      findOne: vi.fn(),
      create: vi.fn((d: any) => ({ ...d })),
      save: vi.fn(async (e: any) => ({ ...e, id: e.id ?? 1 })),
      count: vi.fn().mockResolvedValue(0),
      createQueryBuilder: vi.fn(),
      find: vi.fn().mockResolvedValue([]),
    }
    mockGradeRepo = {
      findOne: vi.fn(async ({ where }: any) => ({ id: where?.id ?? 1, name: 'G', code: 'G' })),
    }
    mockYearRepo = {
      findOne: vi.fn(async ({ where }: any = {}) => {
        if (where?.isCurrent === true) return yearsOpen.find((y) => y.isCurrent) ?? null
        if (where?.schoolYear) return yearsOpen.find((y) => y.schoolYear === where.schoolYear) ?? null
        if (where?.id != null) return yearsOpen.find((y) => y.id === Number(where.id)) ?? null
        return null
      }),
      find: vi.fn(async () => [...yearsOpen]),
      save: vi.fn(async (e: any) => ({ ...e })),
    }

    const txManager: any = {
      save: vi.fn(async (e: any) => ({ ...e, id: e.id ?? 1, created_at: new Date('2026-10-01') })),
      findOne: vi.fn(async () => ({ id: 1, firstname: 'A', lastname: 'B', isNew: true })),
    }
    mockDataSource = {
      isInitialized: true,
      getRepository: vi.fn((entity: any) => {
        const n = entity?.name ?? ''
        if (n === 'StudentEntity') return mockStudentRepo
        if (n === 'GradeEntity') return mockGradeRepo
        if (n === 'YearRepartitionEntity') return mockYearRepo
        return { findOne: vi.fn().mockResolvedValue(null), find: vi.fn().mockResolvedValue([]), create: vi.fn((x: any) => x), save: vi.fn(async (x: any) => ({ ...x, id: 1 })) } as any
      }),
      manager: { transaction: vi.fn(async (cb: any) => cb(txManager)) },
      transaction: vi.fn(async (cb: any) => cb(txManager)),
    }
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDataSource as any)

    vi.spyOn(FileService.prototype as any, 'saveFile').mockImplementation(async (d: any) => ({ id: 9, ...d }))
    vi.spyOn(SchoolService.prototype as any, 'getSchool').mockResolvedValue({ success: true, data: { name: 'Ecole T' }, message: 'ok', error: null } as any)
    vi.spyOn(PaymentService.prototype as any, 'createInitialInscriptionFee').mockResolvedValue(undefined)
    vi.spyOn(PaymentService.prototype as any, 'createReInscriptionFee').mockResolvedValue({ success: true, data: { id: 100 }, message: 'ok', error: null } as any)
    vi.spyOn(DashboardService.prototype as any, 'getStats').mockResolvedValue({ success: true, data: {}, message: 'ok', error: null } as any)
    vi.spyOn(StudentEntity as any, 'generateMatricule').mockReturnValue('ET-S260001')

    auditRecord = vi.fn().mockResolvedValue(undefined)
    ;(global as any).auditLogService = { record: auditRecord }
    ;(global as any).authService = { getCurrentUser: vi.fn().mockResolvedValue(null) }

    service = new StudentService()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (global as any).auditLogService
    delete (global as any).authService
  })

  it('sanctuaire clone : StudentEntity FORBIDDEN (aucune copie élèves N→N+1)', () => {
    expect([...(YearRepartitionService as any).FORBIDDEN_CLONE_ENTITIES]).toContain('StudentEntity')
  })

  it('createStudent sans schoolYear → année courante canonique + audit (jamais NULL)', async () => {
    mockStudentRepo.findOne.mockResolvedValue(null) // pas de doublon
    const r = await service.createStudent({ firstname: 'A', lastname: 'B', gradeId: 1, isNew: true } as any)
    expect(r.success).toBe(true)
    const created = mockStudentRepo.create.mock.calls[0][0]
    expect(created.schoolYear).toBe('2026-2027')
    expect(auditRecord).toHaveBeenCalled()
    const meta = auditRecord.mock.calls[0][0]
    expect(meta.targetEntity).toBe('Student')
    expect(meta.metadata.schoolYear).toBe('2026-2027')
    expect(meta.metadata.isNew).toBe(true)
  })

  it('createStudent vers année clôturée → refus YEAR_CLOSED, save jamais appelé', async () => {
    mockYearRepo.findOne.mockImplementation(async ({ where }: any = {}) => {
      if (where?.schoolYear === '2026-2027') return { id: 2, schoolYear: '2026-2027', status: 'closed', isCurrent: false }
      if (where?.isCurrent === true) return null
      return null
    })
    mockYearRepo.find.mockResolvedValue([{ id: 2, schoolYear: '2026-2027', status: 'closed', isCurrent: false }])
    mockStudentRepo.findOne.mockResolvedValue(null)
    const r = await service.createStudent({ firstname: 'A', lastname: 'B', gradeId: 1, schoolYear: '2026-2027' } as any)
    expect(r.success).toBe(false)
    expect(String(r.error ?? '')).toMatch(/YEAR_CLOSED/)
    expect(mockStudentRepo.create).not.toHaveBeenCalled()
  })

  it('updateStudent changement de grade SANS schoolYear → année porteuse conservée (pas de bascule auto N→N+1)', async () => {
    const existing = { id: 7, firstname: 'A', lastname: 'B', schoolYear: '2025-2026', isNew: true, grade: { id: 1 }, photo: null, documents: [] }
    mockStudentRepo.findOne.mockResolvedValue({ ...existing })
    mockStudentRepo.save.mockImplementation(async (e: any) => ({ ...e }))
    const reinsc = vi.spyOn(PaymentService.prototype as any, 'createReInscriptionFee')
    const r = await service.updateStudent(7, { gradeId: 2 } as any)
    expect(r.success).toBe(true)
    const saved = mockStudentRepo.save.mock.calls[0][0]
    // Année porteuse inchangée malgré login courant 2026-2027.
    expect(saved.schoolYear).toBe('2025-2026')
    expect(saved.isNew).toBe(false)
    // Frais sur l'année porteuse, pas sur la courante par défaut.
    expect(reinsc).toHaveBeenCalled()
    expect(reinsc.mock.calls[0][1]).toBe('2025-2026')
  })

  it('updateStudent avec schoolYear explicite → bascule autorisée (manuel)', async () => {
    const existing = { id: 7, firstname: 'A', lastname: 'B', schoolYear: '2025-2026', isNew: true, grade: { id: 1 }, photo: null, documents: [] }
    mockStudentRepo.findOne.mockResolvedValue({ ...existing })
    mockStudentRepo.save.mockImplementation(async (e: any) => ({ ...e }))
    const r = await service.updateStudent(7, { gradeId: 2, schoolYear: '2026-2027' } as any)
    expect(r.success).toBe(true)
    const saved = mockStudentRepo.save.mock.calls[0][0]
    expect(saved.schoolYear).toBe('2026-2027')
  })

  it('updateStudent schoolYear invalide fournie → refus INVALID_SCHOOL_YEAR', async () => {
    mockStudentRepo.findOne.mockResolvedValue({ id: 7, firstname: 'A', lastname: 'B', schoolYear: '2025-2026', grade: { id: 1 } })
    const r = await service.updateStudent(7, { schoolYear: 'nimporte-quoi' } as any)
    expect(r.success).toBe(false)
    expect(r.error).toBe('INVALID_SCHOOL_YEAR')
  })
})
