import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-uploads') },
}))

vi.mock('#electron/data-source', () => ({
  AppDataSource: { getInstance: vi.fn(), initialize: vi.fn() },
}))
vi.mock('../../data-source', () => ({
  AppDataSource: { getInstance: vi.fn(), initialize: vi.fn() },
}))
vi.mock('#electron/backend/lib/session', () => ({
  getCurrentSupabaseUserId: vi.fn(() => 'user-test'),
  setCurrentSupabaseUserId: vi.fn(),
  getCurrentSchemaName: vi.fn(() => null),
  setCurrentSchemaName: vi.fn(),
}))
vi.mock('../lib/session', () => ({
  getCurrentSupabaseUserId: vi.fn(() => 'user-test'),
  setCurrentSupabaseUserId: vi.fn(),
  getCurrentSchemaName: vi.fn(() => null),
  setCurrentSchemaName: vi.fn(),
}))

import { AppDataSource } from '#electron/data-source'
import { resolveStrictSchoolYear } from '../../lib/yearGuard'
import { schoolYearOfMonthKey, schoolYearMonths, normalizeSchoolYear } from '../../lib/schoolYear'

function genericRepo(overrides: any = {}) {
  const qb: any = {
    leftJoinAndSelect: vi.fn(function (this: any) { return this }),
    innerJoin: vi.fn(function (this: any) { return this }),
    select: vi.fn(function (this: any) { return this }),
    addSelect: vi.fn(function (this: any) { return this }),
    where: vi.fn(function (this: any) { return this }),
    andWhere: vi.fn(function (this: any) { return this }),
    orderBy: vi.fn(function (this: any) { return this }),
    addOrderBy: vi.fn(function (this: any) { return this }),
    groupBy: vi.fn(function (this: any) { return this }),
    skip: vi.fn(function (this: any) { return this }),
    take: vi.fn(function (this: any) { return this }),
    getMany: vi.fn(async () => []),
    getManyAndCount: vi.fn(async () => [[], 0]),
    getOne: vi.fn(async () => null),
    getRawOne: vi.fn(async () => ({ s: 0 })),
    getRawMany: vi.fn(async () => []),
    getCount: vi.fn(async () => 0),
    ...overrides.qb,
  }
  return {
    find: vi.fn(async () => []),
    findOne: vi.fn(async () => null),
    create: vi.fn((x: any) => ({ ...x })),
    save: vi.fn(async (x: any) => ({ ...x, id: (x as any)?.id ?? 1 })),
    count: vi.fn(async () => 0),
    createQueryBuilder: vi.fn(() => qb),
    manager: undefined,
    _qb: qb,
    ...overrides.repo,
  }
}

function mockDataSource(repos: Record<string, any> = {}) {
  const ds: any = {
    isInitialized: true,
    getRepository: vi.fn((entity: any) => repos[entity?.name] ?? genericRepo()),
    manager: { transaction: vi.fn(async (cb: any) => cb({ save: async (x: any) => x })) },
    transaction: vi.fn(async (cb: any) => cb({ save: async (x: any) => x })),
  }
  vi.mocked(AppDataSource.getInstance).mockReturnValue(ds)
  return ds
}

describe('schoolYear strict scope — helpers', () => {
  it('absent → année courante canonique (jamais global, jamais throw)', async () => {
    const sy = await resolveStrictSchoolYear(undefined, 'test')
    expect(sy).toMatch(/^\d{4}-\d{4}$/)
  })

  it('invalide → throw VALIDATION', async () => {
    await expect(resolveStrictSchoolYear('nimporte-quoi', 'test')).rejects.toThrow(/VALIDATION/)
    await expect(resolveStrictSchoolYear('2026', 'test')).resolves.toMatch(/^\d{4}-\d{4}$/) // civile acceptée
    expect(normalizeSchoolYear('2026-2027')).toBe('2026-2027')
  })

  it('month→canon : 09 bascule, 08 année précédente', () => {
    expect(schoolYearOfMonthKey('2026-09')).toBe('2026-2027')
    expect(schoolYearOfMonthKey('2027-08')).toBe('2026-2027')
    expect(schoolYearOfMonthKey('2027-09')).toBe('2027-2028')
    expect(schoolYearOfMonthKey('nope')).toBeNull()
    expect(schoolYearMonths('2026-2027')).toEqual([
      '2026-09', '2026-10', '2026-11', '2026-12',
      '2027-01', '2027-02', '2027-03', '2027-04',
      '2027-05', '2027-06', '2027-07', '2027-08',
    ])
  })
})

describe('schoolYear strict scope — professor', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'warn').mockImplementation(() => {}) })

  it('professor:count invalide → VALIDATION', async () => {
    mockDataSource()
    const { ProfessorService } = await import('../professorService')
    const r = await new ProfessorService().getTotalProfessors('nimporte-quoi' as any)
    expect(r.success).toBe(false)
    expect(r.error).toBe('VALIDATION')
  })

  it('professor:count année vide → 0 (STRICT, jamais global)', async () => {
    mockDataSource()
    const { ProfessorService } = await import('../professorService')
    const r = await new ProfessorService().getTotalProfessors('2099-2100')
    expect(r.success).toBe(true)
    expect((r.data as any)?.nbr_child).toBe(0)
  })

  it('professor:getByCourseAndGrade invalide → VALIDATION', async () => {
    mockDataSource()
    const { ProfessorService } = await import('../professorService')
    const r = await new ProfessorService().getProfessorByCourseAndGrade(1, 1, 'bad-year' as any)
    expect(r.success).toBe(false)
    expect(r.error).toBe('VALIDATION')
  })
})

describe('schoolYear strict scope — comptabilite/cash/teacher', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'warn').mockImplementation(() => {}) })

  it('dashboard/repartition/expense/cash invalide → VALIDATION', async () => {
    mockDataSource()
    const { AccountingService } = await import('../accountingService')
    const svc = new AccountingService()
    expect((await svc.dashboard('nope' as any)).error).toBe('VALIDATION')
    expect((await svc.repartition('nope' as any)).error).toBe('VALIDATION')
    expect((await svc.expenseList({ schoolYear: 'nope' })).error).toBe('VALIDATION')
    expect((await svc.cashDay({ date: '2026-10-01', schoolYear: 'nope' } as any)).error).toBe('VALIDATION')
    expect((await svc.cashMovements({ date: '2026-10-01', schoolYear: 'nope' } as any)).error).toBe('VALIDATION')
    expect((await svc.cashAppend({ montant: 100, sens: 'entree', schoolYear: 'nope' })).error).toBe('VALIDATION')
    expect((await svc.cashOpen({ fond: 0, schoolYear: 'nope' })).error).toBe('VALIDATION')
    expect((await svc.cashClose({ soldeReel: 0, schoolYear: 'nope' } as any)).error).toBe('VALIDATION')
  })

  it('cash:day date hors année → vide (STRICT)', async () => {
    const regRepo = genericRepo({ repo: { findOne: vi.fn(async () => null) } })
    mockDataSource({ CashRegisterEntity: regRepo })
    const { AccountingService } = await import('../accountingService')
    const r = await new AccountingService().cashDay({ date: '2026-03-01', schoolYear: '2026-2027' } as any)
    expect(r.success).toBe(true)
    expect((r.data as any)?.empty).toBe(true)
  })

  it('professor:payments:list mois invalide → VALIDATION ; mois hors année → []', async () => {
    mockDataSource()
    const { AccountingService } = await import('../accountingService')
    const svc = new AccountingService()
    expect((await svc.professorPaymentsList({ schoolYear: 'bad' })).error).toBe('VALIDATION')
    expect((await svc.professorPaymentsStats({ schoolYear: 'bad' })).error).toBe('VALIDATION')
    expect((await svc.professorPaymentsList({ month: 'janvier' } as any)).error).toBe('VALIDATION')
    const r = await svc.professorPaymentsList({ month: '2026-01', schoolYear: '2026-2027' })
    expect(r.success).toBe(true)
    expect(Array.isArray(r.data) ? r.data.length : 0).toBe(0)
  })

  it('teacher:hours mois hors année → [] ; invalide → VALIDATION', async () => {
    mockDataSource()
    const { AccountingService } = await import('../accountingService')
    const svc = new AccountingService()
    expect((await svc.teacherHours({ month: '2026-01', schoolYear: 'bad' } as any)).error).toBe('VALIDATION')
    expect((await svc.teacherHours({ month: 'not-a-month' } as any)).error).toBe('VALIDATION')
    const r = await svc.teacherHours({ month: '2026-01', schoolYear: '2026-2027' })
    expect(r.success).toBe(true)
  })

  it('teacher:validate mois hors année → VALIDATION', async () => {
    mockDataSource()
    const { AccountingService } = await import('../accountingService')
    const r = await new AccountingService().teacherValidate(1, '2026-01', '2026-2027')
    expect(r.success).toBe(false)
    expect(r.error).toBe('VALIDATION')
  })

  it('teacher:pay mois hors année explicite → VALIDATION', async () => {
    mockDataSource()
    const { AccountingService } = await import('../accountingService')
    const r = await new AccountingService().teacherPay(1, '2026-01', { schoolYear: '2026-2027' })
    expect(r.success).toBe(false)
    expect(r.error).toBe('VALIDATION')
  })
})

describe('schoolYear strict scope — absences/devoirs/congés', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'warn').mockImplementation(() => {}) })

  it('absence invalide → VALIDATION ; année vide → []', async () => {
    const absenceRepo = genericRepo({
      qb: { getMany: vi.fn(async () => [{ id: 1, date: new Date('2025-03-01'), type: 'STUDENT', student: { id: 1, firstname: 'A', lastname: 'B' } }]) },
    })
    mockDataSource({ AbsenceEntity: absenceRepo })
    const { AbsenceService } = await import('../absenceService')
    const svc = new AbsenceService()
    expect((await svc.getAllAbsences('STUDENT', 'bad' as any)).error).toBe('VALIDATION')
    const r = await svc.getAllAbsences('STUDENT', '2026-2027')
    expect(r.success).toBe(true)
    expect(Array.isArray(r.data) ? r.data.length : -1).toBe(0)
    await expect(svc.getTotalAbsencesGroupedByStudent(undefined, 'bad' as any)).rejects.toThrow(/VALIDATION/)
  })

  it('homework:getByGrade invalide → VALIDATION', async () => {
    mockDataSource()
    const { HomeworkService } = await import('../homeworkService')
    const r = await new HomeworkService().getHomeworkByGrade(1, 'bad' as any)
    expect(r.success).toBe(false)
    expect(r.error).toBe('VALIDATION')
  })

  it('vacation:getByProfessor invalide → VALIDATION', async () => {
    mockDataSource()
    const { VacationService } = await import('../vacationService')
    const r = await new VacationService().getVacationsByProfessor({ professorId: 1, schoolYear: 'bad' } as any)
    expect(r.success).toBe(false)
    expect(r.error).toBe('VALIDATION')
  })
})

describe('schoolYear strict scope — notes/configs/élèves', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'warn').mockImplementation(() => {}) })

  it('gradeEntry:get/bulkSave invalide → VALIDATION', async () => {
    const studentRepo = genericRepo({ repo: { findOne: vi.fn(async () => ({ id: 1, schoolYear: '2026-2027' })) } })
    mockDataSource({ StudentEntity: studentRepo })
    const { GradeEntryService } = await import('../gradeEntryService')
    const svc = new GradeEntryService()
    const r = await svc.getGradeEntries({ studentId: 1, courseId: 1, period: 'Trimestre 1', schoolYear: 'bad' } as any)
    expect(r.success).toBe(false)
    expect(r.error).toBe('VALIDATION')
    const b = await svc.bulkSaveGrades({ studentId: 1, courseId: 1, period: 'Trimestre 1', grades: [], schoolYear: 'bad' } as any)
    expect(b.success).toBe(false)
    expect(b.error).toBe('VALIDATION')
  })

  it('gradeEntry:centralized invalide → VALIDATION', async () => {
    mockDataSource()
    const { GradeEntryService } = await import('../gradeEntryService')
    const r = await new GradeEntryService().getCentralizedRankings({ gradeId: 1, schoolYear: 'bad' } as any)
    expect(r.success).toBe(false)
    expect(String((r as any)?.error ?? '')).toMatch(/VALIDATION/)
  })

  it('grade-config:get invalide → VALIDATION', async () => {
    mockDataSource()
    const { ConfigNoteService } = await import('../note-config-service')
    const r = await new ConfigNoteService().getApplicableConfig({ schoolId: 1, schoolYear: 'bad' } as any)
    expect(r.success).toBe(false)
    expect(r.error).toBe('VALIDATION')
  })

  it('student:getByGrade invalide → VALIDATION', async () => {
    mockDataSource()
    const { StudentService } = await import('../studentService')
    const r = await new StudentService().getStudentsByGrade(1, 'bad')
    expect(r.success).toBe(false)
    expect(r.error).toBe('VALIDATION')
  })
})
