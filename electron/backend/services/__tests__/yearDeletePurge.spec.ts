import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-year-purge') },
}));

import { YearRepartitionService } from '../yearService';

/**
 * QA suppression répartition + purge du clone (contrat étendu).
 * - Supprimer (année, niveau) exige confirmYear === année canonique
 *   (sinon CONFIRMATION_REQUIRED + aperçu, rien écrit).
 * - Purge les CONFIGS (frais, annuelles+tranches+échéances, rubriques,
 *   customs, barème+catégories) du même (année, niveau).
 * - Bourses liées → CASCADE AUTO d'office (paiements liés → bourses →
 *   configs, transaction atomique ; compteurs purged.scholarships /
 *   purged.cascade_payments + message "bourse(s) liée(s) purgée(s) aussi").
 * - Registres/clôtures/comptes/compteurs jamais touchés ;
 *   fichiers jamais supprimés (NULL) ; année fermée → YEAR_CLOSED.
 */
describe('YearService — delete purge le clone (configs-only)', () => {
  const rep = (over: any = {}) => ({
    id: 5,
    schoolYear: '2026-2027',
    level: 'SECONDAIRE',
    periodConfigurations: [{ name: 'T1', start: new Date('2026-09-01'), end: new Date('2027-06-30') }],
    isCurrent: false,
    status: 'active',
    closedAt: null,
    ...over,
  });

  function mockPurgeDs(seed: any = {}) {
    const calls: Record<string, any[][]> = {};
    const saves: Record<string, any[][]> = {};
    const mkRepo = (name: string, rows: any[] = [], extra: any = {}) => {
      calls[name] = [];
      saves[name] = [];
      return {
        find: vi.fn(async () => [...rows]),
        findOne: vi.fn(async ({ where }: any = {}) => {
          if (where && (where as any).id != null) return rows.find((r: any) => Number(r?.id) === Number((where as any).id)) ?? null;
          return rows[0] ?? null;
        }),
        delete: vi.fn(async (arg: any) => {
          calls[name].push([arg]);
          return { affected: Array.isArray(arg) ? arg.length : 1 };
        }),
        save: vi.fn(async (x: any) => {
          saves[name].push([x]);
          return { ...x };
        }),
        count: vi.fn(async () => extra.count ?? 0),
      };
    };
    const repos: Record<string, any> = {
      YearRepartitionEntity: mkRepo('YearRepartitionEntity', seed.years ?? [rep()]),
      GradeEntity: mkRepo('GradeEntity', seed.grades ?? [
        { id: 27, level: 'SECONDAIRE' },
        { id: 30, level: 'SECONDAIRE' },
        { id: 10, level: 'PRIMAIRE' },
      ]),
      PaymentConfigEntity: mkRepo('PaymentConfigEntity', seed.configs ?? []),
      ScholarshipEntity: mkRepo('ScholarshipEntity', seed.scholarships ?? []),
      PaymentAnnualConfigEntity: mkRepo('PaymentAnnualConfigEntity', seed.annuals ?? []),
      TranchConfigEntity: mkRepo('TranchConfigEntity', seed.tranches ?? []),
      TrancheEntryEntity: mkRepo('TrancheEntryEntity', seed.entries ?? []),
      FeeItemEntity: mkRepo('FeeItemEntity', seed.fees ?? []),
      CustomPaymentConfigEntity: mkRepo('CustomPaymentConfigEntity', seed.customs ?? []),
      GradingConfigEntity: mkRepo('GradingConfigEntity', seed.gradings ?? []),
      EvaluationCategoryEntity: mkRepo('EvaluationCategoryEntity', seed.categories ?? []),
      StudentEntity: mkRepo('StudentEntity', seed.students ?? []),
      ProfessorEntity: mkRepo('ProfessorEntity', seed.professors ?? []),
      PaymentEntity: mkRepo('PaymentEntity', seed.payments ?? []),
      AbsenceEntity: mkRepo('AbsenceEntity', seed.absences ?? []),
      GradeEntryEntity: mkRepo('GradeEntryEntity', seed.gradeEntries ?? []),
      CalculatedGradeEntity: mkRepo('CalculatedGradeEntity', seed.calculated ?? []),
      TeachingAssignmentEntity: mkRepo('TeachingAssignmentEntity', seed.assignments ?? []),
      ScheduleEntity: mkRepo('ScheduleEntity', seed.schedules ?? []),
      HomeworkEntity: mkRepo('HomeworkEntity', seed.homeworks ?? []),
      ProfessorPaymentEntity: mkRepo('ProfessorPaymentEntity', seed.profPayments ?? []),
      TeacherHourLogEntity: mkRepo('TeacherHourLogEntity', seed.hourLogs ?? []),
      SalarySlipEntity: mkRepo('SalarySlipEntity', seed.salarySlips ?? []),
      ExpenseEntity: mkRepo('ExpenseEntity', seed.expenses ?? []),
      CashMovementEntity: mkRepo('CashMovementEntity', seed.cashMovements ?? []),
      BankTransactionEntity: mkRepo('BankTransactionEntity', seed.bankTx ?? []),
      FileEntity: mkRepo('FileEntity', seed.files ?? []),
      AuditLogEntity: mkRepo('AuditLogEntity', seed.auditLogs ?? []),
    };
    const getRepository: any = vi.fn((e: any) => repos[(e as any)?.name] ?? mkRepo((e as any)?.name ?? '?', []));
    const mockDS: any = {
      isInitialized: true,
      getRepository,
      transaction: vi.fn(async (cb: any) => cb({ getRepository })),
    };
    return { calls, saves, repos, mockDS };
  }

  async function loadService(mockDS: any) {
    const { AppDataSource } = await import('../../../data-source');
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDS);
    return new YearRepartitionService();
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sans confirmYear → CONFIRMATION_REQUIRED + aperçu, rien écrit', async () => {
    const { calls, mockDS } = mockPurgeDs({
      configs: [{ id: 1, classId: '27', schoolYear: '2026-2027', level: 'SECONDAIRE' }],
    });
    const svc = await loadService(mockDS);
    const r = await svc.deleteYearRepartition(5);
    expect(r.success).toBe(false);
    expect(r.error).toBe('CONFIRMATION_REQUIRED');
    expect((r.data as any)?.schoolYear).toBe('2026-2027');
    expect((r.data as any)?.configCounts?.payment_configs).toBe(1);
    for (const k of Object.keys(calls)) expect(calls[k]).toHaveLength(0);
  });

  it('purge (2026-2027, SECONDAIRE) : configs du niveau, autres niveaux/années intacts', async () => {
    const { calls, mockDS } = mockPurgeDs({
      configs: [
        { id: 1, classId: '27', schoolYear: '2026-2027', level: 'SECONDAIRE' },
        { id: 2, classId: '10', schoolYear: '2026-2027', level: 'PRIMAIRE' },
        { id: 3, classId: '27', schoolYear: '2025-2026', level: 'SECONDAIRE' },
        { id: 4, classId: '27', schoolYear: null, level: null },
      ],
      annuals: [{ id: 11, schoolYear: '2026-2027', grade: { id: 27 } }],
      tranches: [
        { id: 21, paymentAnnualConfig: { id: 11 } },
        { id: 22, paymentAnnualConfig: { id: 99 } },
      ],
      entries: [
        { id: 31, tranchConfig: { id: 21 } },
        { id: 32, tranchConfig: { id: 22 } },
      ],
      fees: [
        { id: 41, gradeId: 27, schoolYear: '2026-2027' },
        { id: 42, gradeId: 10, schoolYear: '2026-2027' },
      ],
      customs: [
        { id: 51, gradeId: 27, schoolYear: '2026-2027', name: 'Custom S' },
        { id: 52, gradeId: 10, schoolYear: '2026-2027', name: 'Custom P' },
      ],
      gradings: [
        { id: 61, schoolYear: '2026-2027', level: 'SECONDAIRE' },
        { id: 62, schoolYear: '2026-2027', level: null },
        { id: 63, schoolYear: '2025-2026', level: 'SECONDAIRE' },
      ],
      categories: [
        { id: 71, config: { id: 61 } },
        { id: 72, config: { id: 63 } },
      ],
    });
    const svc = await loadService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    expect(r.error).toBeNull();
    const flat = (n: string) => (calls[n] ?? []).flatMap((a) => (Array.isArray(a[0]) ? a[0] : [a[0]]));
    expect(flat('PaymentConfigEntity')).toEqual([1]);
    expect(flat('TrancheEntryEntity')).toEqual([31]);
    expect(flat('TranchConfigEntity')).toEqual([21]);
    expect(flat('PaymentAnnualConfigEntity')).toEqual([11]);
    expect(flat('FeeItemEntity')).toEqual([41]);
    expect(flat('CustomPaymentConfigEntity')).toEqual([51]);
    expect(flat('GradingConfigEntity')).toEqual([61]);
    expect(flat('EvaluationCategoryEntity')).toEqual([71]);
    // Ligne répartition supprimée.
    expect(flat('YearRepartitionEntity')).toEqual([5]);
    // Compteurs d'exécution == aperçu.
    expect((r.data as any)?.configCounts?.payment_configs).toBe(1);
    expect((r.data as any)?.configCounts?.custom_configs).toBe(1);
    expect((r.data as any)?.purged?.payment_configs).toBe(1);
    expect((r.data as any)?.purged?.custom_configs).toBe(1);
    expect(r.message).toMatch(/supprimée/);
  });

  it('sanctuaire : registres/clôtures/comptes/compteurs jamais demandés, fichiers jamais supprimés', async () => {
    const { mockDS, calls } = mockPurgeDs({});
    const svc = await loadService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    const names = (mockDS.getRepository.mock.calls as any[][]).map((c) => (c[0] as any)?.name ?? String(c[0]));
    for (const n of ['CashRegisterEntity', 'CashClosureEntity', 'BankAccountEntity', 'ReceiptCounterEntity', 'ProfessorPaymentCounterEntity', 'SchoolEntity']) {
      expect(names).not.toContain(n);
    }
    expect(calls['FileEntity'] ?? []).toHaveLength(0);
  });

  it('bourses liées → CASCADE AUTO sans flag (paiements liés → bourses → configs, compteurs + message)', async () => {
    const { calls, mockDS } = mockPurgeDs({
      configs: [{ id: 1, classId: '27', schoolYear: '2026-2027', level: 'SECONDAIRE' }],
      scholarships: [{ id: 9, configId: 1, schoolYear: '2026-2027', deleted_at: null }],
      payments: [{ id: 201, schoolYear: '2025-2026', scholarshipId: 9, studentId: 101 }],
    });
    (global as any).auditLogService = { record: async () => undefined };
    const svc = await loadService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    expect(r.error).toBeNull();
    const flat = (n: string) => (calls[n] ?? []).flatMap((a) => (Array.isArray(a[0]) ? a[0] : [a[0]]));
    expect(flat('ScholarshipEntity')).toEqual([9]);
    expect(flat('PaymentEntity')).toEqual(expect.arrayContaining([201]));
    expect(flat('PaymentConfigEntity')).toEqual([1]);
    expect(flat('YearRepartitionEntity')).toEqual([5]);
    expect((r.data as any)?.purged?.scholarships).toBe(1);
    expect((r.data as any)?.purged?.cascade_payments).toBe(1);
    expect(r.message).toMatch(/1 bourse\(s\) liée\(s\) purgée\(s\) aussi/);
    delete (global as any).auditLogService;
  });

  it("bourses + onScholarships='cascade' (compat) : même cascade auto, année supprimée", async () => {
    const { calls, mockDS } = mockPurgeDs({
      configs: [{ id: 1, classId: '27', schoolYear: '2026-2027', level: 'SECONDAIRE' }],
      scholarships: [{ id: 9, configId: 1, schoolYear: '2026-2027', deleted_at: null, studentId: 101 }],
      payments: [{ id: 201, schoolYear: '2025-2026', scholarshipId: 9, studentId: 101 }],
    });
    const svc = await loadService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027', onScholarships: 'cascade' });
    expect(r.success).toBe(true);
    const flat = (n: string) => (calls[n] ?? []).flatMap((a) => (Array.isArray(a[0]) ? a[0] : [a[0]]));
    expect(flat('ScholarshipEntity')).toEqual([9]);
    expect(flat('PaymentEntity')).toEqual(expect.arrayContaining([201]));
    expect(flat('YearRepartitionEntity')).toEqual([5]);
    expect((r.data as any)?.purged?.scholarships).toBe(1);
    expect((r.data as any)?.purged?.cascade_payments).toBe(1);
  });

  it('prod 2026-2027 SECONDAIRE : paiements même année mais élèves autres niveaux → purgés (jamais de filtre grade)', async () => {
    const { calls, mockDS } = mockPurgeDs({
      grades: [
        { id: 27, level: 'SECONDAIRE' },
        { id: 10, level: 'PRIMAIRE' },
      ],
      students: [
        { id: 101, schoolYear: '2026-2027', isNew: true, created_at: new Date('2026-10-02'), matricule: 'ES-S260001', grade: { id: 27 }, gradeId: 27 },
        { id: 102, schoolYear: '2026-2027', isNew: true, created_at: new Date('2026-10-03'), matricule: 'ES-P260001', grade: { id: 10 }, gradeId: 10 },
        { id: 100, schoolYear: '2025-2026', isNew: true, created_at: new Date('2025-10-01'), matricule: 'ES-S250001', grade: { id: 27 }, gradeId: 27 },
      ],
      payments: [
        { id: 201, schoolYear: '2026-2027', studentId: 101 },
        { id: 202, schoolYear: '2026-2027', studentId: 102 },
        // Autre année, élève non-origine de l'année supprimée → intact.
        { id: 203, schoolYear: '2025-2026', studentId: 100 },
      ],
    });
    const svc = await loadService(mockDS);
    const preview = await svc.previewDeleteYear(5);
    expect(preview.success).toBe(true);
    // Preview compte les 2 paiements 2026-2027 (tous niveaux), pas celui de 2025-2026.
    expect((preview.data as any)?.dataCounts?.payments).toBe(2);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    const flat = (n: string) => (calls[n] ?? []).flatMap((a) => (Array.isArray(a[0]) ? a[0] : [a[0]]));
    // Les 2 paiements même année purgés quel que soit le niveau du grade élève.
    expect(flat('PaymentEntity')).toEqual(expect.arrayContaining([201, 202]));
    expect(flat('PaymentEntity')).not.toContain(203);
    expect((r.data as any)?.purged?.payments).toBe(2);
    // Preview == exécution sur les paiements.
    expect((r.data as any)?.dataCounts?.payments).toBe((preview.data as any)?.dataCounts?.payments);
  });

  it('overlap bourse : paiement même année lié à bourse purgée → compté 1x en cascade (preview==exécution)', async () => {
    const seed = {
      configs: [{ id: 1, classId: '27', schoolYear: '2026-2027', level: 'SECONDAIRE' }],
      scholarships: [{ id: 9, configId: 1, schoolYear: '2026-2027', deleted_at: null, studentId: 101 }],
      payments: [
        { id: 201, schoolYear: '2026-2027', studentId: 101, scholarshipId: 9 },
        { id: 202, schoolYear: '2026-2027', studentId: 102 },
      ],
    };
    const m = mockPurgeDs(seed);
    const svc = await loadService(m.mockDS);
    const preview = await svc.previewDeleteYear(5);
    expect(preview.success).toBe(true);
    // Dédupe avant comptage : 201 en cascade, 202 en payments (pas de double-compte).
    expect((preview.data as any)?.dataCounts?.payments).toBe(1);
    expect((preview.data as any)?.dataCounts?.cascade_payments).toBe(1);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    expect((r.data as any)?.purged?.payments).toBe(1);
    expect((r.data as any)?.purged?.cascade_payments).toBe(1);
    expect((r.data as any)?.dataCounts?.payments).toBe((preview.data as any)?.dataCounts?.payments);
    expect((r.data as any)?.dataCounts?.cascade_payments).toBe((preview.data as any)?.dataCounts?.cascade_payments);
  });

  it('année clôturée → YEAR_CLOSED, rien écrit', async () => {
    const { calls, mockDS } = mockPurgeDs({ years: [rep({ status: 'closed' })] });
    const svc = await loadService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(false);
    expect(r.error).toBe('YEAR_CLOSED');
    for (const k of Object.keys(calls)) expect(calls[k]).toHaveLength(0);
  });
});
