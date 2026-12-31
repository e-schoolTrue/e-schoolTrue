import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-uploads') },
}))

import { DashboardService } from '../dashboardService'
import { AppDataSource } from '../../../data-source'
import { StudentService } from '../studentService'
import { ProfessorEntity } from '../../entities/professor'
import { GradeEntity } from '../../entities/grade'
import { PaymentEntity } from '../../entities/payment'
import { AbsenceEntity } from '../../entities/absence'

// Année figée pour des tests déterministes : défaut '2026-2027', explicite respecté.
vi.mock('../../lib/yearGuard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/yearGuard')>()
  const { normalizeSchoolYear } = await import('../../lib/schoolYear')
  return {
    ...actual,
    resolveTargetSchoolYear: async (explicit?: unknown) => normalizeSchoolYear(explicit) ?? '2026-2027',
  }
})

// Helper to create mock query builder with chaining
function mockQbChain(overrides: Record<string, any> = {}) {
  const chain: any = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    orWhere: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    addOrderBy: vi.fn().mockReturnThis(),
    leftJoinAndSelect: vi.fn().mockReturnThis(),
    innerJoin: vi.fn().mockReturnThis(),
    take: vi.fn().mockReturnThis(),
    getMany: vi.fn().mockResolvedValue([]),
    getRawMany: vi.fn().mockResolvedValue([{ count: '0' }]),
    getRawOne: vi.fn().mockResolvedValue({}),
  }
  Object.assign(chain, overrides)
  return chain
}

describe('DashboardService', () => {
  let service: DashboardService
  let mockProfessorRepo: any
  let mockGradeRepo: any
  let mockPaymentRepo: any
  let mockAbsenceRepo: any
  let mockDataSource: any

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})

    mockProfessorRepo = {
      count: vi.fn().mockResolvedValue(10),
      createQueryBuilder: vi.fn(() => mockQbChain({ getRawMany: vi.fn().mockResolvedValue([{ count: '10' }]) })),
    }
    mockGradeRepo = {
      count: vi.fn().mockResolvedValue(5),
    }
    mockPaymentRepo = {
      find: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      createQueryBuilder: vi.fn(),
    }
    mockAbsenceRepo = {
      createQueryBuilder: vi.fn(),
    }

    mockDataSource = {
      getRepository: vi.fn((entity: any) => {
        const name = entity?.name ?? ''
        if (name.includes('Professor')) return mockProfessorRepo
        if (name.includes('Grade')) return mockGradeRepo
        if (name.includes('Payment')) return mockPaymentRepo
        if (name.includes('Absence')) return mockAbsenceRepo
        return {
          count: vi.fn().mockResolvedValue(0),
          find: vi.fn().mockResolvedValue([]),
          createQueryBuilder: vi.fn(() => mockQbChain()),
        } as any
      }),
    }

    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDataSource as any)

    service = new DashboardService()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // -------------------------------------------------------------------------
  // 1. getTotalStudents/Professors/Classes count
  // -------------------------------------------------------------------------
  it('1. getTotalProfessors compte DISTINCT via affectations STRICT de l’année', async () => {
    mockProfessorRepo.createQueryBuilder.mockReturnValue(
      mockQbChain({ getRawMany: vi.fn().mockResolvedValue([{ count: '12' }]) })
    )
    const result = await service.getTotalProfessors('2025-2026')
    expect(result.success).toBe(true)
    expect(result.data).toBe(12)
    const qb = mockProfessorRepo.createQueryBuilder.mock.results[0].value
    expect(qb.innerJoin).toHaveBeenCalledWith(
      'professor.teaching',
      'teaching',
      'teaching.schoolYear IN (:...sys)',
      expect.objectContaining({ sys: expect.arrayContaining(['2025-2026']) })
    )
  })

  it('1a. getTotalProfessors défaut = année courante (jamais global) → 0 si aucune affectation', async () => {
    mockProfessorRepo.createQueryBuilder.mockReturnValue(
      mockQbChain({ getRawMany: vi.fn().mockResolvedValue([{ count: '0' }]) })
    )
    const result = await service.getTotalProfessors()
    expect(result.success).toBe(true)
    expect(result.data).toBe(0)
    const qb = mockProfessorRepo.createQueryBuilder.mock.results[0].value
    expect(qb.innerJoin).toHaveBeenCalledWith(
      'professor.teaching',
      'teaching',
      'teaching.schoolYear IN (:...sys)',
      expect.objectContaining({ sys: expect.arrayContaining(['2026-2027']) })
    )
  })

  it('1b. getTotalClasses returns count', async () => {
    mockGradeRepo.count.mockResolvedValue(7)
    const result = await service.getTotalClasses()
    expect(result.success).toBe(true)
    expect(result.data).toBe(7)
  })

  it('1c. getTotalStudents delegates to StudentService', async () => {
    const spy = vi.spyOn(StudentService.prototype as any, 'getTotalStudents').mockResolvedValue({
      success: true,
      data: 100,
      message: 'ok',
      error: null,
    })
    const result = await service.getTotalStudents()
    expect(result.success).toBe(true)
    expect(result.data).toBe(100)
    expect(spy).toHaveBeenCalled()
  })

  it('1d. getTotalProfessors handles error gracefully', async () => {
    mockProfessorRepo.createQueryBuilder.mockImplementation(() => {
      throw new Error('db error')
    })
    const result = await service.getTotalProfessors()
    expect(result.success).toBe(false)
    expect(result.data).toBeNull()
    expect(result.error).toContain('db error')
  })

  it('1e. getTotalClasses handles error', async () => {
    mockGradeRepo.count.mockRejectedValue(new Error('fail'))
    const result = await service.getTotalClasses()
    expect(result.success).toBe(false)
  })

  // -------------------------------------------------------------------------
  // 2. getRecentPayments returns 5 with studentName
  // -------------------------------------------------------------------------
  it('2. getRecentPayments returns 5 with studentName mapping', async () => {
    const payments: any[] = Array.from({ length: 5 }, (_, i) => ({
      id: i + 1,
      amount: 100 + i * 10,
      schoolYear: '2026-2027',
      created_at: new Date(`2026-01-0${i + 1}`),
      student: { firstname: `First${i}`, lastname: `Last${i}`, schoolYear: '2026-2027' },
    }))
    mockPaymentRepo.find.mockResolvedValue(payments)

    const result = await service.getRecentPayments(5, '2026-2027')

    expect(result.success).toBe(true)
    // Verrou année : sur-récupération (take élargi) puis filtre mémoire sur l'année du login.
    expect(mockPaymentRepo.find).toHaveBeenCalledWith({
      relations: ['student'],
      order: { created_at: 'DESC' },
      take: 15,
    })
    expect(result.data).toHaveLength(5)
    expect(result.data[0]).toEqual(
      expect.objectContaining({
        id: 1,
        studentName: 'First0 Last0',
        amount: 100,
      })
    )
    expect(result.data[0].date).toBeInstanceOf(Date)
  })

  it('2b. getRecentPayments handles empty', async () => {
    mockPaymentRepo.find.mockResolvedValue([])
    const result = await service.getRecentPayments(5)
    expect(result.success).toBe(true)
    expect(result.data).toEqual([])
  })

  // -------------------------------------------------------------------------
  // 3. getPaymentStats groups by month last 6 months, handles empty
  // -------------------------------------------------------------------------
  it('3. getPaymentStats groups by month (last 6 months) and handles empty', async () => {
    // Create payments across two months
    const now = new Date()
    const lastMonth = new Date(now)
    lastMonth.setMonth(now.getMonth() - 1)

    const payments = [
      { amount: 100, created_at: new Date(now) },
      { amount: 200, created_at: new Date(now) },
      { amount: 150, created_at: new Date(lastMonth) },
    ]
    const qb = mockQbChain({
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue(payments),
    })
    mockPaymentRepo.createQueryBuilder.mockReturnValue(qb)

    const result = await service.getPaymentStats()

    expect(result.success).toBe(true)
    // Original code groups by French month long name
    // Verify that at least one month key exists and amounts summed
    const keys = Object.keys(result.data)
    expect(keys.length).toBeGreaterThan(0)
    const total = Object.values(result.data as Record<string, number>).reduce((a: number, b: any) => a + Number(b), 0)
    expect(total).toBe(450)
    // Verify date filter used: last 6 months
    expect(qb.where).toHaveBeenCalledWith('payment.created_at >= :startDate', expect.objectContaining({ startDate: expect.any(Date) }))
    expect(qb.andWhere).toHaveBeenCalledWith('payment.created_at <= :endDate', expect.objectContaining({ endDate: expect.any(Date) }))
  })

  it('3b. getPaymentStats handles empty payments', async () => {
    const qb = mockQbChain({
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue([]),
    })
    mockPaymentRepo.createQueryBuilder.mockReturnValue(qb)

    const result = await service.getPaymentStats()
    expect(result.success).toBe(true)
    expect(result.data).toEqual({})
  })

  it('3c. getPaymentStats handles error', async () => {
    mockPaymentRepo.createQueryBuilder.mockImplementation(() => {
      throw new Error('qb fail')
    })
    const result = await service.getPaymentStats()
    expect(result.success).toBe(false)
    expect(result.data).toBeNull()
  })

  // -------------------------------------------------------------------------
  // 4. getRecentAbsences includes both STUDENT and PROFESSOR with correct mapping
  // -------------------------------------------------------------------------
  it('4. getRecentAbsences includes both STUDENT and PROFESSOR with correct mapping', async () => {
    const absences: any[] = [
      {
        id: 1,
        date: new Date('2026-10-05'),
        absenceType: 'FULL_DAY',
        justified: false,
        type: 'STUDENT',
        student: { firstname: 'Ali', lastname: 'Ben' },
        professor: null,
        grade: { name: '6eme' },
        course: null,
      },
      {
        id: 2,
        date: new Date('2026-10-06'),
        absenceType: 'MORNING',
        justified: true,
        type: 'PROFESSOR',
        student: null,
        professor: { firstname: 'Prof', lastname: 'X' },
        grade: { name: '5eme' },
        course: null,
      },
      {
        id: 3,
        date: new Date('2026-10-07'),
        absenceType: 'COURSE',
        justified: false,
        type: 'PROFESSOR',
        student: null,
        professor: null, // unknown professor case
        grade: null,
        course: { name: 'Math' },
      },
      {
        // Hors année (janvier 2026 → 2025-2026) : exclue du scope 2026-2027.
        id: 4,
        date: new Date('2026-01-12'),
        absenceType: 'FULL_DAY',
        justified: false,
        type: 'STUDENT',
        student: { firstname: 'Hors', lastname: 'Annee' },
        professor: null,
        grade: { name: '6eme' },
        course: null,
      },
    ]

    const qb = mockQbChain({
      leftJoinAndSelect: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      addOrderBy: vi.fn().mockReturnThis(),
      take: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue(absences),
    })
    mockAbsenceRepo.createQueryBuilder.mockReturnValue(qb)

    const result = await service.getRecentAbsences(5)

    expect(result.success).toBe(true)
    expect(result.data).toHaveLength(3)

    // STUDENT mapping
    expect(result.data[0].studentName).toBe('Ali Ben')
    expect(result.data[0].className).toBe('6eme')
    expect(result.data[0].type).toBe('STUDENT')

    // PROFESSOR mapping
    expect(result.data[1].studentName).toBe('Prof X')
    expect(result.data[1].className).toBe('5eme')
    expect(result.data[1].type).toBe('PROFESSOR')

    // Unknown professor fallback + course name fallback
    expect(result.data[2].studentName).toBe('Professeur inconnu')
    expect(result.data[2].className).toBe('Math')
  })

  it('4b. getRecentAbsences handles empty', async () => {
    const qb = mockQbChain({
      leftJoinAndSelect: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      addOrderBy: vi.fn().mockReturnThis(),
      take: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue([]),
    })
    mockAbsenceRepo.createQueryBuilder.mockReturnValue(qb)

    const result = await service.getRecentAbsences(5)
    expect(result.success).toBe(true)
    expect(result.data).toEqual([])
  })

  // -------------------------------------------------------------------------
  // 5. getAbsenceStats uses date filter (last 3 months) and groups by grade + Professeurs, handles empty
  // -------------------------------------------------------------------------
  it('5. getAbsenceStats groups by grade and Professeurs with date filter (last 3 months)', async () => {
    const absences: any[] = [
      { type: 'STUDENT', grade: { name: '6eme' }, date: new Date('2026-10-05') },
      { type: 'STUDENT', grade: { name: '6eme' }, date: new Date('2026-10-06') },
      { type: 'STUDENT', grade: { name: '5eme' }, date: new Date('2026-10-07') },
      { type: 'PROFESSOR', grade: null, date: new Date('2026-10-08') },
      { type: 'PROFESSOR', grade: null, date: new Date('2026-10-09') },
      // Hors année (janvier 2026 → 2025-2026) : exclue du scope 2026-2027.
      { type: 'STUDENT', grade: { name: '6eme' }, date: new Date('2026-01-10') },
    ]

    const qb = mockQbChain({
      leftJoinAndSelect: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue(absences),
    })
    mockAbsenceRepo.createQueryBuilder.mockReturnValue(qb)

    const result = await service.getAbsenceStats()

    expect(result.success).toBe(true)
    expect(result.data.student['6eme']).toBe(2)
    expect(result.data.student['5eme']).toBe(1)
    expect(result.data.professor['Professeurs']).toBe(2)

    // Verify date filter uses last 3 months with ISO date strings
    expect(qb.where).toHaveBeenCalledWith('absence.date >= :startDate', expect.objectContaining({ startDate: expect.any(String) }))
    expect(qb.andWhere).toHaveBeenCalledWith('absence.date <= :endDate', expect.objectContaining({ endDate: expect.any(String) }))

    // Validate ISO format YYYY-MM-DD
    const startDate = qb.where.mock.calls[0][1].startDate as string
    expect(startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('5b. getAbsenceStats handles empty', async () => {
    const qb = mockQbChain({
      leftJoinAndSelect: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue([]),
    })
    mockAbsenceRepo.createQueryBuilder.mockReturnValue(qb)

    const result = await service.getAbsenceStats()
    expect(result.success).toBe(true)
    expect(result.data).toEqual({ student: {}, professor: {} })
  })

  it('5c. getAbsenceStats handles error', async () => {
    mockAbsenceRepo.createQueryBuilder.mockImplementation(() => {
      throw new Error('abs fail')
    })
    const result = await service.getAbsenceStats()
    expect(result.success).toBe(false)
  })

  // -------------------------------------------------------------------------
  // 6. getStats Promise.all aggregation
  // -------------------------------------------------------------------------
  it('6. getStats aggregates via Promise.all', async () => {
    vi.spyOn(service as any, 'getTotalStudents').mockResolvedValue({ success: true, data: 100, message: 'ok', error: null })
    vi.spyOn(service as any, 'getTotalProfessors').mockResolvedValue({ success: true, data: 20, message: 'ok', error: null })
    vi.spyOn(service as any, 'getTotalClasses').mockResolvedValue({ success: true, data: 5, message: 'ok', error: null })
    vi.spyOn(service as any, 'getRecentPayments').mockResolvedValue({
      success: true,
      data: [{ id: 1, studentName: 'A B', amount: 100, date: new Date() }],
      message: 'ok',
      error: null,
    })
    vi.spyOn(service as any, 'getRecentProfessorPayments').mockResolvedValue({
      success: true,
      data: [{ id: 2, professorName: 'P X', amount: 200, date: new Date() }],
      message: 'ok',
      error: null,
    })
    vi.spyOn(service as any, 'getRecentAbsences').mockResolvedValue({
      success: true,
      data: [{ id: 1, studentName: 'C D', className: '6eme', date: new Date(), absenceType: 'FULL_DAY', justified: false, type: 'STUDENT' }],
      message: 'ok',
      error: null,
    })

    const result = await service.getStats()

    expect(result.success).toBe(true)
    expect(result.data.stats.totalStudents).toBe(100)
    expect(result.data.stats.totalProfessors).toBe(20)
    expect(result.data.stats.totalClasses).toBe(5)
    expect(result.data.stats.recentPayments).toHaveLength(1)
    expect(result.data.stats.recentProfessorPayments).toHaveLength(1)
    expect(result.data.stats.recentAbsences).toHaveLength(1)

    // Verify parallel execution: all called
    // Verrou année : `getStats` propage l'année du login (ici `undefined` = défaut serveur).
    expect((service as any).getTotalStudents).toHaveBeenCalledWith(undefined)
    expect((service as any).getTotalProfessors).toHaveBeenCalledWith(undefined)
    expect((service as any).getTotalClasses).toHaveBeenCalled()
    expect((service as any).getRecentPayments).toHaveBeenCalledWith(5, undefined)
    expect((service as any).getRecentProfessorPayments).toHaveBeenCalledWith(5, undefined)
    expect((service as any).getRecentAbsences).toHaveBeenCalledWith(5, undefined)
  })

  it('6a-bis. getTotalStudents scopé sur année explicite (verrou login)', async () => {
    const scoped = new DashboardService()
    const result = await scoped.getTotalStudents('2024-2025')
    // Dépôt mocké vide → effectif scopé 0, sans casser la délégation sans paramètre.
    expect(result.success).toBe(true)
    expect(result.data).toBe(0)
  })

  it('6b. getStats handles partial null data gracefully', async () => {
    vi.spyOn(service as any, 'getTotalStudents').mockResolvedValue({ success: true, data: null, message: 'ok', error: null })
    vi.spyOn(service as any, 'getTotalProfessors').mockResolvedValue({ success: false, data: null, message: 'err', error: 'fail' })
    vi.spyOn(service as any, 'getTotalClasses').mockResolvedValue({ success: true, data: 0, message: 'ok', error: null })
    vi.spyOn(service as any, 'getRecentPayments').mockResolvedValue({ success: true, data: null, message: 'ok', error: null })
    vi.spyOn(service as any, 'getRecentAbsences').mockResolvedValue({ success: true, data: null, message: 'ok', error: null })

    const result = await service.getStats()

    expect(result.success).toBe(true)
    expect(result.data.stats.totalStudents).toBe(0) // fallback to 0 when data null
    expect(result.data.stats.totalProfessors).toBe(0)
    expect(result.data.stats.recentPayments).toEqual([])
    expect(result.data.stats.recentAbsences).toEqual([])
  })

  // -------------------------------------------------------------------------
  // 7. Error handling for limit NaN in getRecentPayments
  // -------------------------------------------------------------------------
  it('7. getRecentPayments handles NaN limit gracefully without throwing', async () => {
    // If limit is NaN, TypeORM take(NaN) might be weird – service should not throw
    mockPaymentRepo.find.mockImplementation(async (opts: any) => {
      // Simulate handling: if take is NaN, return empty or default 5
      if (Number.isNaN(opts.take)) {
        // service might pass NaN through; we ensure it doesn't crash
        return []
      }
      return []
    })

    // Current implementation passes limit directly to take; we test it doesn't throw
    const result = await service.getRecentPayments(NaN as any)
    // Should return success true or false but not throw
    expect(result).toBeDefined()
    expect([true, false]).toContain(result.success)
    // If it returns success false, error should be defined; if success true, data should be array
    if (result.success) {
      expect(Array.isArray(result.data)).toBe(true)
    }
  })

  it('7b. getRecentPayments handles undefined limit defaults to 5', async () => {
    mockPaymentRepo.find.mockResolvedValue([])
    const result = await service.getRecentPayments(undefined as any)
    // Even with undefined, should default via function default param
    // But if undefined passed explicitly, JS default applies only if param is undefined
    expect(result.success).toBe(true)
  })

  // -------------------------------------------------------------------------
  // 7c. Paie profs + absences scopées par année (verrou année vide → 0)
  // -------------------------------------------------------------------------
  it('7c. getRecentProfessorPayments scope mois de paie → année, exclut hors-année', async () => {
    const profPayRepo = {
      find: vi.fn().mockResolvedValue([
        { id: 1, amount: 50000, month: '2026-10', created_at: new Date('2026-10-05'), professor: { firstname: 'A', lastname: 'B' } },
        { id: 2, amount: 60000, month: '2026-01', created_at: new Date('2026-01-15'), professor: { firstname: 'C', lastname: 'D' } },
        // Sans mois : repli created_at (oct. 2026 → 2026-2027, conservée).
        { id: 3, amount: 70000, month: null, created_at: new Date('2026-10-06'), professor: { firstname: 'E', lastname: 'F' } },
      ]),
    }
    mockDataSource.getRepository.mockImplementation((entity: any) => {
      if (entity?.name === 'ProfessorPaymentEntity') return profPayRepo
      const name = entity?.name ?? ''
      if (name.includes('Professor')) return mockProfessorRepo
      if (name.includes('Grade')) return mockGradeRepo
      if (name.includes('Payment')) return mockPaymentRepo
      if (name.includes('Absence')) return mockAbsenceRepo
      return { count: vi.fn().mockResolvedValue(0), find: vi.fn().mockResolvedValue([]), createQueryBuilder: vi.fn(() => mockQbChain()) } as any
    })
    const result = await service.getRecentProfessorPayments(5, '2026-2027')
    expect(result.success).toBe(true)
    expect(result.data.map((p: any) => p.id).sort()).toEqual([1, 3])
    // Sur-récupération puis filtre mémoire, comme les paies élèves.
    expect(profPayRepo.find).toHaveBeenCalledWith(expect.objectContaining({ take: 15 }))
  })

  it('7d. getProfessorPaymentStats année vide → {} (paies hors-année exclues)', async () => {
    const qb = mockQbChain({
      getMany: vi.fn().mockResolvedValue([
        { amount: 50000, month: '2026-01', created_at: new Date('2026-01-15') },
      ]),
    })
    const profPayRepo = { createQueryBuilder: vi.fn(() => qb) }
    mockDataSource.getRepository.mockImplementation((entity: any) => {
      if (entity?.name === 'ProfessorPaymentEntity') return profPayRepo
      const name = entity?.name ?? ''
      if (name.includes('Professor')) return mockProfessorRepo
      if (name.includes('Grade')) return mockGradeRepo
      if (name.includes('Payment')) return mockPaymentRepo
      if (name.includes('Absence')) return mockAbsenceRepo
      return { count: vi.fn().mockResolvedValue(0), find: vi.fn().mockResolvedValue([]), createQueryBuilder: vi.fn(() => mockQbChain()) } as any
    })
    const result = await service.getProfessorPaymentStats('2026-2027')
    expect(result.success).toBe(true)
    expect(result.data).toEqual({})
  })

  it('7e. getRecentAbsences année vide → [] quand tout est hors-année', async () => {
    const qb = mockQbChain({
      getMany: vi.fn().mockResolvedValue([
        { id: 9, date: new Date('2026-01-12'), absenceType: 'FULL_DAY', justified: false, type: 'STUDENT', student: { firstname: 'H', lastname: 'A' }, professor: null, grade: { name: '6eme' }, course: null },
      ]),
    })
    mockAbsenceRepo.createQueryBuilder.mockReturnValue(qb)
    const result = await service.getRecentAbsences(5, '2026-2027')
    expect(result.success).toBe(true)
    expect(result.data).toEqual([])
  })

  // -------------------------------------------------------------------------
  // 8. Dashboard handles no data gracefully
  // -------------------------------------------------------------------------
  it('8. dashboard handles no data gracefully across all methods', async () => {
    mockProfessorRepo.createQueryBuilder.mockReturnValue(
      mockQbChain({ getRawMany: vi.fn().mockResolvedValue([{ count: '0' }]) })
    )
    mockGradeRepo.count.mockResolvedValue(0)
    vi.spyOn(StudentService.prototype as any, 'getTotalStudents').mockResolvedValue({
      success: true,
      data: 0,
      message: 'ok',
      error: null,
    })

    // Payments / Absences empty
    mockPaymentRepo.find.mockResolvedValue([])
    const emptyQb = mockQbChain({
      leftJoinAndSelect: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      addOrderBy: vi.fn().mockReturnThis(),
      take: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue([]),
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      getManyAndCount: vi.fn().mockResolvedValue([[], 0]),
    })
    mockAbsenceRepo.createQueryBuilder.mockReturnValue(emptyQb)
    mockPaymentRepo.createQueryBuilder.mockReturnValue(
      mockQbChain({
        where: vi.fn().mockReturnThis(),
        andWhere: vi.fn().mockReturnThis(),
        orderBy: vi.fn().mockReturnThis(),
        getMany: vi.fn().mockResolvedValue([]),
      })
    )

    const [students, professors, classes, payments, absences, stats] = await Promise.all([
      service.getTotalStudents(),
      service.getTotalProfessors(),
      service.getTotalClasses(),
      service.getRecentPayments(5),
      service.getRecentAbsences(5),
      service.getAbsenceStats(),
    ])

    expect(students.data).toBe(0)
    expect(professors.data).toBe(0)
    expect(classes.data).toBe(0)
    expect(payments.data).toEqual([])
    expect(absences.data).toEqual([])
    expect(stats.data).toEqual({ student: {}, professor: {} })

    // Full stats aggregation with empty
    vi.spyOn(service as any, 'getTotalStudents').mockResolvedValue({ success: true, data: 0, message: 'ok', error: null })
    vi.spyOn(service as any, 'getTotalProfessors').mockResolvedValue({ success: true, data: 0, message: 'ok', error: null })
    vi.spyOn(service as any, 'getTotalClasses').mockResolvedValue({ success: true, data: 0, message: 'ok', error: null })
    vi.spyOn(service as any, 'getRecentPayments').mockResolvedValue({ success: true, data: [], message: 'ok', error: null })
    vi.spyOn(service as any, 'getRecentAbsences').mockResolvedValue({ success: true, data: [], message: 'ok', error: null })

    const full = await service.getStats()
    expect(full.success).toBe(true)
    expect(full.data.stats.totalStudents).toBe(0)
    expect(full.data.stats.recentPayments).toEqual([])
    expect(full.data.stats.recentAbsences).toEqual([])
  })

  it('2c. getRecentPayments anti-récidive : orphelin exclu (élève mort ou autre année)', async () => {
    mockPaymentRepo.find.mockResolvedValue([
      // Vivant même année → conservé.
      { id: 1, amount: 100, schoolYear: '2026-2027', created_at: new Date('2026-10-05'), student: { firstname: 'A', lastname: 'B', schoolYear: '2026-2027' } },
      // Orphelin : élève joint mort (supprimé avec l'année) → exclu.
      { id: 2, amount: 200, schoolYear: '2026-2027', created_at: new Date('2026-10-06'), student: null },
      // Orphelin : élève d'une autre année → exclu.
      { id: 3, amount: 300, schoolYear: '2026-2027', created_at: new Date('2026-10-07'), student: { firstname: 'C', lastname: 'D', schoolYear: '2025-2026' } },
      // Paiement hors-année → exclu.
      { id: 4, amount: 400, schoolYear: '2025-2026', created_at: new Date('2026-10-08'), student: { firstname: 'E', lastname: 'F', schoolYear: '2025-2026' } },
      // Divergence NULL alignée strict (compteur élèves) : paiement sans année → exclu.
      { id: 5, amount: 500, schoolYear: null, created_at: new Date('2026-10-09'), student: { firstname: 'G', lastname: 'H', schoolYear: '2026-2027' } },
      // Élève sans année → exclu (strict).
      { id: 6, amount: 600, schoolYear: '2026-2027', created_at: new Date('2026-10-10'), student: { firstname: 'I', lastname: 'J', schoolYear: null } },
    ])
    const result = await service.getRecentPayments(5, '2026-2027')
    expect(result.success).toBe(true)
    expect(result.data.map((r: any) => r.id)).toEqual([1])
  })

  it('8b. getStats handles exception and returns fallback zeros', async () => {
    vi.spyOn(service as any, 'getTotalStudents').mockRejectedValue(new Error('boom'))
    const result = await service.getStats()
    expect(result.success).toBe(false)
    expect(result.data.stats.totalStudents).toBe(0)
    expect(result.data.stats.totalProfessors).toBe(0)
    expect(result.data.stats.recentPayments).toEqual([])
  })
})
