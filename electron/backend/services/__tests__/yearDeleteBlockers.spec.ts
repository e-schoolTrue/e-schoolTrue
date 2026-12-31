import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-year-blockers') },
}));

import { YearRepartitionService } from '../yearService';
import { AuditLogService, getAuditRetentionCutoff } from '../auditLogService';
import { AppDataSource } from '../../../data-source';

/**
 * Régression des 4 BLOQUANTS review (fichiers electron/ UNIQUEMENT, mocks
 * uniquement — jamais de DB réelle, jamais de src/*).
 * - B1 : la purge 7j EXCLUT les logs Student (signal de réinscription /
 *   changement de classe lu par `deleteYearRepartition`) ; rétention longue
 *   (plafond 100k, priorité aux non-Student) dans `init()`.
 * - B2 : cutoff de rétention en UTC explicite (même référentiel que
 *   `createdAt` SQLite), testé avec instants absolus (valable sous toute TZ).
 * - B3 : `deleteIds` somme l'`affected` réel, propage l'erreur (rollback) et
 *   déduplique l'overlap payments/cascade_payments avant comptage.
 * - B4 : le repli "sans configs" est filtré par niveau/grade comme les configs ;
 *   configId NULL → conservé avec warning explicite (traçabilité).
 */

// ---------------------------------------------------------------------------
// Helpers mocks année (même contrat que yearDeletePurge/Staged)
// ---------------------------------------------------------------------------
const T1_START = new Date('2026-09-01T00:00:00');
const T1_END = new Date('2027-06-30T23:59:59');

const rep2027 = (over: any = {}) => ({
  id: 5,
  schoolYear: '2026-2027',
  level: 'SECONDAIRE',
  periodConfigurations: [{ name: 'T1', start: T1_START, end: T1_END }],
  isCurrent: false,
  status: 'active',
  closedAt: null,
  ...over,
});
const rep2026 = (over: any = {}) => ({
  id: 4,
  schoolYear: '2025-2026',
  level: 'SECONDAIRE',
  periodConfigurations: [{ name: 'T1', start: new Date('2025-09-01'), end: new Date('2026-06-30') }],
  isCurrent: false,
  status: 'active',
  closedAt: null,
  ...over,
});

function mockYearDs(seed: any = {}, overrides: Record<string, any> = {}) {
  const calls: Record<string, any[][]> = {};
  const saves: Record<string, any[][]> = {};
  const mkRepo = (name: string, rows: any[] = []) => {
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
        return { ...x, id: (x as any)?.id ?? 999 };
      }),
      count: vi.fn(async () => 0),
      ...(overrides[name] ?? {}),
    };
  };
  const repos: Record<string, any> = {
    YearRepartitionEntity: mkRepo('YearRepartitionEntity', seed.years ?? [rep2027(), rep2026()]),
    GradeEntity: mkRepo('GradeEntity', seed.grades ?? [{ id: 27, level: 'SECONDAIRE' }, { id: 10, level: 'PRIMAIRE' }]),
    PaymentConfigEntity: mkRepo('PaymentConfigEntity', seed.configs ?? []),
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
    ScholarshipEntity: mkRepo('ScholarshipEntity', seed.scholarships ?? []),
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

async function loadYearService(mockDS: any) {
  vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDS);
  return new YearRepartitionService();
}

const flat = (calls: Record<string, any[][]>, n: string) =>
  (calls[n] ?? []).flatMap((a) => (Array.isArray(a[0]) ? a[0] : [a[0]]));

// ---------------------------------------------------------------------------
// Helpers mocks audit
// ---------------------------------------------------------------------------
function mockAuditQb(overrides: any = {}) {
  return {
    andWhere: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    addOrderBy: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    take: vi.fn().mockReturnThis(),
    delete: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    execute: vi.fn().mockResolvedValue({ affected: 0 }),
    getManyAndCount: vi.fn().mockResolvedValue([[], 0]),
    getMany: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function mockAuditDs(mockRepo: any) {
  return {
    getRepository: vi.fn(() => mockRepo),
    query: vi.fn().mockResolvedValue(undefined),
  };
}

describe('Bloquants review — yearDelete/audit (B1/B2/B3/B4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    delete (global as any).localBackupService;
    delete (global as any).auditLogService;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (global as any).localBackupService;
    delete (global as any).auditLogService;
  });

  // -----------------------------------------------------------------------
  // B1 — purge 7j exclut le signal Student ; init() le préserve (rétention longue)
  // -----------------------------------------------------------------------
  it('B1. purge() exclut targetEntity Student du DELETE (signal réinscription préservé)', async () => {
    const deleteQb = mockAuditQb({ execute: vi.fn().mockResolvedValue({ affected: 0 }) });
    const mockRepo: any = {
      create: vi.fn((d: any) => d),
      save: vi.fn(async (e: any) => e),
      count: vi.fn().mockResolvedValue(0),
      remove: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue(undefined),
      createQueryBuilder: vi.fn(() => deleteQb),
    };
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockAuditDs(mockRepo) as any);
    const svc = new AuditLogService();
    await svc.purge();
    expect(deleteQb.delete).toHaveBeenCalled();
    const [sql, params] = deleteQb.where.mock.calls[0];
    expect(String(sql)).toContain(':cutoff');
    expect(params).toEqual(expect.objectContaining({ cutoff: expect.any(String) }));
    // Exclusion documentée : aucun log Student ne passe la fenêtre 7j.
    expect(String(sql)).toContain(`"targetEntity" != 'Student'`);
  });

  it('B1. init() écrête les non-Student d\'abord et conserve les logs Student (rétention longue)', async () => {
    const deleteQb = mockAuditQb({ execute: vi.fn().mockResolvedValue({ affected: 0 }) });
    const cullQb = mockAuditQb({
      getMany: vi.fn().mockResolvedValue([
        { id: 1, targetEntity: 'Student', summary: "Réinscription de l'élève" },
        { id: 2, targetEntity: 'User', summary: 'Connexion' },
      ]),
    });
    const mockRepo: any = {
      create: vi.fn((d: any) => d),
      save: vi.fn(async (e: any) => e),
      count: vi.fn().mockResolvedValue(100_002),
      remove: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue(undefined),
      createQueryBuilder: vi.fn().mockReturnValueOnce(deleteQb).mockReturnValueOnce(cullQb),
    };
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockAuditDs(mockRepo) as any);
    const svc = new AuditLogService();
    await svc.init();
    // Seule la ligne non-Student est écrêtée ; le signal Student est conservé.
    expect(mockRepo.remove).toHaveBeenCalledTimes(1);
    expect(mockRepo.remove).toHaveBeenCalledWith([{ id: 2, targetEntity: 'User', summary: 'Connexion' }]);
  });

  it('B1. init() conserve une fenêtre 100% Student (plafond appliqué aux tours suivants)', async () => {
    const deleteQb = mockAuditQb({ execute: vi.fn().mockResolvedValue({ affected: 0 }) });
    const cullQb = mockAuditQb({
      getMany: vi.fn().mockResolvedValue([{ id: 1, targetEntity: 'Student', summary: 'changement de classe' }]),
    });
    const mockRepo: any = {
      create: vi.fn((d: any) => d),
      save: vi.fn(async (e: any) => e),
      count: vi.fn().mockResolvedValue(100_001),
      remove: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue(undefined),
      createQueryBuilder: vi.fn().mockReturnValueOnce(deleteQb).mockReturnValueOnce(cullQb),
    };
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockAuditDs(mockRepo) as any);
    const svc = new AuditLogService();
    await svc.init();
    expect(mockRepo.remove).not.toHaveBeenCalled();
  });

  // -----------------------------------------------------------------------
  // B2 — cutoff UTC explicite (un seul référentiel, TZ fixée par instants absolus)
  // -----------------------------------------------------------------------
  it('B2. getAuditRetentionCutoff est en UTC explicite (instant absolu → chaîne exacte)', () => {
    // Instant absolu : l'attendu est identique sous TOUTE TZ système.
    expect(getAuditRetentionCutoff(new Date('2026-01-08T12:00:00.000Z'))).toBe('2026-01-01 12:00:00');
    // Instant à cheval sur minuit avec offset : seule la lecture UTC donne juste.
    expect(getAuditRetentionCutoff(new Date('2026-07-08T00:30:00+02:00'))).toBe('2026-06-30 22:30:00');
    // Fenêtre exacte de 7 jours calendaires UTC (insensible DST).
    expect(getAuditRetentionCutoff(new Date('2026-03-29T12:00:00.000Z'))).toBe('2026-03-22 12:00:00');
  });

  // -----------------------------------------------------------------------
  // B3 — affected réel, erreur propagée (rollback), overlap dédupliqué
  // -----------------------------------------------------------------------
  it('B3. purged compte l\'affected réel, pas les ids demandés', async () => {
    const { mockDS } = mockYearDs(
      {
        payments: [
          { id: 201, schoolYear: '2026-2027', studentId: 101 },
          { id: 202, schoolYear: '2026-2027', studentId: 102 },
        ],
      },
      // Driver qui ne supprime qu'1 ligne sur 2 demandées.
      { PaymentEntity: { delete: vi.fn(async (arg: any) => ({ affected: 1 })) } },
    );
    const svc = await loadYearService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    expect((r.data as any)?.purged?.payments).toBe(1);
  });

  it('B3. échec delete → erreur propagée (rollback), année NON supprimée, pas de succès partiel', async () => {
    const { calls, repos, mockDS } = mockYearDs({
      payments: [{ id: 201, schoolYear: '2026-2027', studentId: 101 }],
    });
    // La transaction partage les mêmes instances de repos : l'échec se propage.
    repos.PaymentEntity.delete.mockRejectedValueOnce(new Error('disk I/O'));
    const svc = await loadYearService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(false);
    // Rollback : la ligne année n'a jamais été supprimée.
    expect(flat(calls, 'YearRepartitionEntity')).toEqual([]);
  });

  it('B3. overlap payments/cascade dédupliqué : chaque id supprimé et compté une fois', async () => {
    const { calls, mockDS } = mockYearDs({
      configs: [{ id: 1, classId: '27', schoolYear: '2026-2027', level: 'SECONDAIRE' }],
      scholarships: [{ id: 9, configId: 1, schoolYear: '2026-2027', deleted_at: null, studentId: 101 }],
      payments: [
        { id: 201, schoolYear: '2026-2027', studentId: 101, scholarshipId: 9 },
        { id: 202, schoolYear: '2026-2027', studentId: 102 },
      ],
    });
    const svc = await loadYearService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    // 201 = cascade (lié bourse 9), 202 = paiement simple : 2 ids uniques.
    expect((r.data as any)?.purged?.cascade_payments).toBe(1);
    expect((r.data as any)?.purged?.payments).toBe(1);
    const payCalls = calls['PaymentEntity'] ?? [];
    expect(payCalls).toHaveLength(2);
    expect(flat(calls, 'PaymentEntity').filter((v) => v === 201)).toHaveLength(1);
    expect(flat(calls, 'PaymentEntity').sort()).toEqual([201, 202]);
  });

  // -----------------------------------------------------------------------
  // B4 — repli scopé niveau + configId NULL conservé avec warning
  // -----------------------------------------------------------------------
  it('B4. repli sans configs : filtré par niveau/grade ; configId NULL conservé + warning', async () => {
    const seed = {
      // Scope SECONDAIRE : la config PRIMAIRE 77 existe mais n'est PAS dans le scope.
      configs: [{ id: 77, classId: '10', schoolYear: '2026-2027', level: 'PRIMAIRE' }],
      scholarships: [
        // Autre niveau via config rattachée → EXCLUE du repli.
        { id: 9, configId: 77, schoolYear: '2026-2027', deleted_at: null, studentId: 101 },
        // Config introuvable + élève SECONDAIRE (grade 27) → INCLUSE (repli grade).
        { id: 11, configId: 999, schoolYear: '2026-2027', deleted_at: null, studentId: 101 },
        // Config introuvable + élève PRIMAIRE (grade 10) → EXCLUE (repli grade).
        { id: 12, configId: 999, schoolYear: '2026-2027', deleted_at: null, studentId: 102 },
        // configId NULL → CONSERVÉE avec warning (jamais purgée silencieusement).
        { id: 13, configId: null, schoolYear: '2026-2027', deleted_at: null, studentId: 101 },
      ],
      students: [
        { id: 101, schoolYear: null, gradeId: 27, matricule: 'M101' },
        { id: 102, schoolYear: null, gradeId: 10, matricule: 'M102' },
      ],
    };
    const m1 = mockYearDs(seed);
    const svc1 = await loadYearService(m1.mockDS);
    const preview = await svc1.previewDeleteYear(5);
    expect(preview.success).toBe(true);
    // Seule la bourse 11 passe le repli scopé niveau.
    expect((preview.data as any)?.guards?.SCHOLARSHIPS_EXIST).toBe(1);
    expect((preview.data as any)?.dataCounts?.scholarships).toBe(1);
    // Traçabilité configId NULL : warning explicite.
    const warnings = (preview.data as any)?.warnings as string[];
    expect(warnings.some((w) => /configId NULL/.test(w))).toBe(true);

    const m2 = mockYearDs(seed);
    const svc2 = await loadYearService(m2.mockDS);
    const r = await svc2.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    expect(flat(m2.calls, 'ScholarshipEntity')).toEqual([11]);
    expect((r.data as any)?.purged?.scholarships).toBe(1);
  });

  it('B4. purge globale (sans niveau) : vrai repli année, NULL toujours conservé + tracé', async () => {
    const seed = {
      years: [rep2027({ level: null }), rep2026({ level: null })],
      // Aucune config : branche repli (année, sans filtre niveau).
      configs: [],
      scholarships: [
        { id: 9, configId: 77, schoolYear: '2026-2027', deleted_at: null, studentId: 101 },
        { id: 13, configId: null, schoolYear: '2026-2027', deleted_at: null, studentId: 101 },
      ],
      students: [{ id: 101, schoolYear: null, gradeId: 27, matricule: 'M101' }],
    };
    const m = mockYearDs(seed);
    const svc = await loadYearService(m.mockDS);
    const preview = await svc.previewDeleteYear(5);
    expect(preview.success).toBe(true);
    // Sans niveau : le repli couvre l'année (bourse 9 incluse), la NULL reste exclue + warning.
    expect((preview.data as any)?.guards?.SCHOLARSHIPS_EXIST).toBe(1);
    const warnings = (preview.data as any)?.warnings as string[];
    expect(warnings.some((w) => /configId NULL/.test(w))).toBe(true);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    expect(flat(m.calls, 'ScholarshipEntity')).toEqual([9]);
  });
});
