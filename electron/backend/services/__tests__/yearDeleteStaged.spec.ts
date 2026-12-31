import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-year-staged') },
}));

import { YearRepartitionService } from '../yearService';

/**
 * QA suppression d'année par étapes (contrat validé).
 * Mocks uniquement — jamais de DB réelle.
 * - preview lecture pure (aucune écriture) : shape année/niveau/plage,
 *   compteurs configs + données, Z/W/ambiguous, profs, gardes.
 * - origine Z supprimé avec traces strictes (fichiers à NULL, jamais delete).
 * - hérité W reversé (UPDATE schoolYear=O), jamais supprimé.
 * - created_at NULL → conservé (ambiguous, jamais supprimé).
 * - ORPHAN_YEAR quand aucun O ni année antérieure ouverte (rien écrit).
 * - YEAR_CLOSED refuse ; bourses liées = CASCADE AUTO (jamais de refus).
 * - annuaire profs conservé par défaut ; assignments(C) purgés.
 * - preview == exécution (compteurs identiques).
 */
describe('YearService — delete staged (preview + suppressions ciblées)', () => {
  const T1_START = new Date('2026-09-01T00:00:00');
  const T1_END = new Date('2027-06-30T23:59:59');

  const year2027 = (over: any = {}) => ({
    id: 5,
    schoolYear: '2026-2027',
    level: 'SECONDAIRE',
    periodConfigurations: [{ name: 'T1', start: T1_START, end: T1_END }],
    isCurrent: false,
    status: 'active',
    closedAt: null,
    ...over,
  });
  const year2026 = (over: any = {}) => ({
    id: 4,
    schoolYear: '2025-2026',
    level: 'SECONDAIRE',
    periodConfigurations: [{ name: 'T1', start: new Date('2025-09-01'), end: new Date('2026-06-30') }],
    isCurrent: false,
    status: 'active',
    closedAt: null,
    ...over,
  });

  function mockDs(seed: any = {}) {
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
      };
    };
    const repos: Record<string, any> = {
      YearRepartitionEntity: mkRepo('YearRepartitionEntity', seed.years ?? [year2027(), year2026()]),
      GradeEntity: mkRepo('GradeEntity', seed.grades ?? [{ id: 27, level: 'SECONDAIRE' }]),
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

  async function loadService(mockDS: any) {
    const { AppDataSource } = await import('../../../data-source');
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDS);
    return new YearRepartitionService();
  }

  const flat = (calls: Record<string, any[][]>, n: string) =>
    (calls[n] ?? []).flatMap((a) => (Array.isArray(a[0]) ? a[0] : [a[0]]));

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

  it('preview lecture pure : shape complet, Z/W/ambiguous, gardes, zéro écriture', async () => {
    const { calls, saves, mockDS } = mockDs({
      students: [
        { id: 101, schoolYear: '2026-2027', isNew: true, created_at: new Date('2026-10-02'), matricule: 'ES-S260001' },
        { id: 102, schoolYear: '2026-2027', isNew: false, created_at: new Date('2026-10-03'), matricule: 'ES-S250009' },
        { id: 100, schoolYear: '2025-2026', isNew: false, created_at: new Date('2025-10-01'), matricule: 'ES-S250009' },
        { id: 103, schoolYear: '2026-2027', isNew: true, created_at: null, matricule: 'ES-S260077' },
      ],
      payments: [{ id: 201, schoolYear: '2026-2027', studentId: 101 }],
      absences: [{ id: 301, date: new Date('2026-11-05'), studentId: 101 }],
      gradeEntries: [{ id: 401, studentId: 101, evaluationDate: new Date('2026-11-06') }],
      assignments: [{ id: 501, schoolYear: '2026-2027', professorId: 61 }],
      professors: [{ id: 61, matricule: 'PRF-1', created_at: new Date('2026-09-10') }],
      profPayments: [{ id: 601, month: '2026-10', professorId: 61 }],
      expenses: [{ id: 701, schoolYear: '2026-2027', expenseDate: new Date('2026-10-11') }],
    });
    const svc = await loadService(mockDS);
    const r = await svc.previewDeleteYear(5);
    expect(r.success).toBe(true);
    const d = r.data as any;
    expect(d.schoolYear).toBe('2026-2027');
    expect(d.level).toBe('SECONDAIRE');
    expect(d.range).not.toBeNull();
    expect(d.dataCounts.payments).toBe(1);
    expect(d.dataCounts.absences).toBe(1);
    expect(d.dataCounts.grade_entries).toBe(1);
    expect(d.dataCounts.assignments).toBe(1);
    expect(d.dataCounts.professor_payments).toBe(1);
    expect(d.dataCounts.expenses).toBe(1);
    // Z = 101 (origine stricte) ; W = 102 (origine 2025-2026) ; ambiguous = 103 (created_at NULL).
    expect(d.students.originIds).toEqual([101]);
    expect(d.students.inherited).toEqual([{ id: 102, origin: '2025-2026' }]);
    expect(d.students.ambiguousIds).toEqual([103]);
    expect(d.students.counts).toMatchObject({ origin: 1, inherited: 1, ambiguous: 1, total: 3 });
    expect(d.professors.assignmentsC).toBe(1);
    expect(d.professors.annuaireConserved).toBe(1);
    expect(d.guards.SCHOLARSHIPS_EXIST).toBe(0);
    expect(d.guards.ORPHAN_YEAR).toBe(false);
    expect(d.guards.BACKUP_REQUIRED).toBe(true);
    // Lecture pure : aucun delete, aucun save sur AUCUN repo.
    for (const k of Object.keys(calls)) expect(calls[k]).toHaveLength(0);
    for (const k of Object.keys(saves)) expect(saves[k]).toHaveLength(0);
  });

  it('exécution : Z supprimé (traces strictes, fichiers NULL), W reversé vers O, NULL conservé', async () => {
    const { calls, saves, mockDS } = mockDs({
      students: [
        { id: 101, schoolYear: '2026-2027', isNew: true, created_at: new Date('2026-10-02'), matricule: 'ES-S260001', documentId: 901, photoId: 902 },
        { id: 102, schoolYear: '2026-2027', isNew: false, created_at: new Date('2026-10-03'), matricule: 'ES-S250009' },
        { id: 100, schoolYear: '2025-2026', isNew: false, created_at: new Date('2025-10-01'), matricule: 'ES-S250009' },
        { id: 103, schoolYear: '2026-2027', isNew: true, created_at: null, matricule: 'ES-S260077' },
      ],
      payments: [{ id: 201, schoolYear: '2026-2027', studentId: 101 }],
      absences: [{ id: 301, date: new Date('2026-11-05'), studentId: 101 }],
      gradeEntries: [{ id: 401, studentId: 101, evaluationDate: new Date('2026-11-06') }],
      calculated: [{ id: 402, studentId: 101 }],
      files: [{ id: 901, studentId: 101, name: 'doc.pdf', path: '/x', type: 'pdf' }],
    });
    const svc = await loadService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    // Z supprimé avec ses traces.
    expect(flat(calls, 'StudentEntity')).toEqual([101]);
    expect(flat(calls, 'PaymentEntity')).toEqual(expect.arrayContaining([201]));
    expect(flat(calls, 'AbsenceEntity')).toEqual(expect.arrayContaining([301]));
    expect(flat(calls, 'GradeEntryEntity')).toEqual(expect.arrayContaining([401]));
    expect(flat(calls, 'CalculatedGradeEntity')).toEqual(expect.arrayContaining([402]));
    // Fichiers : mis à NULL (save), jamais supprimés (delete).
    expect(calls['FileEntity']).toHaveLength(0);
    const fileSaves = (saves['FileEntity'] ?? []).map((a) => a[0]);
    expect(fileSaves.length).toBeGreaterThanOrEqual(1);
    for (const f of fileSaves) {
      expect(f.student).toBeNull();
      expect(f.id).toBe(901);
    }
    // W reversé vers O (UPDATE), jamais supprimé.
    expect(flat(calls, 'StudentEntity')).not.toContain(102);
    const stuSaves = (saves['StudentEntity'] ?? []).map((a) => a[0]);
    const revert = stuSaves.find((s) => s.id === 102);
    expect(revert?.schoolYear).toBe('2025-2026');
    // NULL conservé : ni supprimé, ni reversé.
    expect(flat(calls, 'StudentEntity')).not.toContain(103);
    expect(stuSaves.find((s) => s.id === 103 && s.schoolYear !== '2026-2027')).toBeUndefined();
    // Ancienne année (100) intacte.
    expect(flat(calls, 'StudentEntity')).not.toContain(100);
    // Ligne année supprimée en dernier.
    expect(flat(calls, 'YearRepartitionEntity')).toEqual([5]);
    expect((r.data as any)?.deletedStudents).toBe(1);
    expect((r.data as any)?.revertedStudents).toBe(1);
    expect((r.data as any)?.ambiguousStudents).toBe(1);
  });

  it('ORPHAN_YEAR : hérité sans O ni année antérieure ouverte → refus, rien écrit', async () => {
    const { calls, saves, mockDS } = mockDs({
      years: [year2027()],
      students: [
        { id: 104, schoolYear: '2026-2027', isNew: false, created_at: new Date('2026-10-04'), matricule: 'ES-S260099' },
      ],
    });
    const svc = await loadService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(false);
    expect(r.error).toBe('ORPHAN_YEAR');
    for (const k of Object.keys(calls)) expect(calls[k]).toHaveLength(0);
    for (const k of Object.keys(saves)) expect(saves[k]).toHaveLength(0);
  });

  it('prod 2026-2027 SECONDAIRE : paiements même année tous niveaux purgés, preview==exécution', async () => {
    const seed = {
      grades: [{ id: 27, level: 'SECONDAIRE' }, { id: 10, level: 'PRIMAIRE' }],
      students: [
        { id: 101, schoolYear: '2026-2027', isNew: true, created_at: new Date('2026-10-02'), matricule: 'ES-S260001', grade: { id: 27 }, gradeId: 27 },
        { id: 102, schoolYear: '2026-2027', isNew: true, created_at: new Date('2026-10-03'), matricule: 'ES-P260001', grade: { id: 10 }, gradeId: 10 },
        { id: 100, schoolYear: '2025-2026', isNew: false, created_at: new Date('2025-10-01'), matricule: 'ES-S250009' },
      ],
      payments: [
        { id: 201, schoolYear: '2026-2027', studentId: 101 },
        { id: 202, schoolYear: '2026-2027', studentId: 102 },
        { id: 203, schoolYear: '2025-2026', studentId: 100 },
      ],
    };
    const m1 = mockDs(seed);
    const svc1 = await loadService(m1.mockDS);
    const preview = await svc1.previewDeleteYear(5);
    expect(preview.success).toBe(true);
    expect((preview.data as any)?.dataCounts?.payments).toBe(2);
    const m2 = mockDs(seed);
    const svc2 = await loadService(m2.mockDS);
    const exec = await svc2.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(exec.success).toBe(true);
    expect(flat(m2.calls, 'PaymentEntity')).toEqual(expect.arrayContaining([201, 202]));
    expect(flat(m2.calls, 'PaymentEntity')).not.toContain(203);
    expect((exec.data as any)?.purged?.payments).toBe(2);
    expect((exec.data as any)?.dataCounts?.payments).toBe((preview.data as any)?.dataCounts?.payments);
    expect((exec.data as any)?.dataCounts).toEqual((preview.data as any)?.dataCounts);
  });

  it('YEAR_CLOSED refuse (preview + delete), rien écrit', async () => {
    const { calls, mockDS } = mockDs({ years: [year2027({ status: 'closed' }), year2026()] });
    const svc = await loadService(mockDS);
    const p = await svc.previewDeleteYear(5);
    expect(p.success).toBe(true);
    expect((p.data as any)?.guards?.YEAR_CLOSED).toBe(true);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(false);
    expect(r.error).toBe('YEAR_CLOSED');
    for (const k of Object.keys(calls)) expect(calls[k]).toHaveLength(0);
  });

  it("CASCADE AUTO : bourses liées purgées d'office sans flag (paiements liés → bourses → configs)", async () => {
    const seed = {
      configs: [{ id: 1, classId: '27', schoolYear: '2026-2027', level: 'SECONDAIRE' }],
      scholarships: [{ id: 9, configId: 1, schoolYear: '2026-2027', deleted_at: null, studentId: 101 }],
      payments: [
        { id: 201, schoolYear: '2026-2027', studentId: 101, scholarshipId: 9 },
        { id: 202, schoolYear: '2026-2027', studentId: 102 },
      ],
    };
    // Sans flag : succès direct (fini le refus par défaut).
    const m1 = mockDs(seed);
    const svc1 = await loadService(m1.mockDS);
    const auto = await svc1.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(auto.success).toBe(true);
    expect(auto.error).toBeNull();
    expect(flat(m1.calls, 'ScholarshipEntity')).toEqual([9]);
    expect(flat(m1.calls, 'PaymentEntity')).toEqual(expect.arrayContaining([201, 202]));
    expect((auto.data as any)?.purged?.scholarships).toBe(1);
    expect((auto.data as any)?.purged?.cascade_payments).toBe(1);
    expect(auto.message).toMatch(/1 bourse\(s\) liée\(s\) purgée\(s\) aussi/);

    // Flag explicite 'cascade' : compat, même résultat.
    const m2 = mockDs(seed);
    const svc2 = await loadService(m2.mockDS);
    const cascade = await svc2.deleteYearRepartition(5, { confirmYear: '2026-2027', onScholarships: 'cascade' });
    expect(cascade.success).toBe(true);
    expect(flat(m2.calls, 'ScholarshipEntity')).toEqual([9]);
    expect(flat(m2.calls, 'PaymentEntity')).toEqual(expect.arrayContaining([201, 202]));
    expect((cascade.data as any)?.purged?.scholarships).toBe(1);
    expect((cascade.data as any)?.purged?.cascade_payments).toBe(1);

    // Flag legacy 'reject' : ignoré (compat), cascade auto quand même.
    const m3 = mockDs(seed);
    const svc3 = await loadService(m3.mockDS);
    const legacy = await svc3.deleteYearRepartition(5, { confirmYear: '2026-2027', onScholarships: 'reject' as any });
    expect(legacy.success).toBe(true);
    expect(flat(m3.calls, 'ScholarshipEntity')).toEqual([9]);
  });

  it('backup en échec : avertissement non bloquant, purge poursuivie sans backup frais', async () => {
    const { calls, mockDS } = mockDs({});
    (global as any).localBackupService = {
      createBackup: vi.fn(async () => ({ success: false, data: null, error: 'NO_SPACE', message: 'disque plein' })),
    };
    const svc = await loadService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    expect(r.error).toBeNull();
    expect((r.data as any)?.backupId).toBeNull();
    expect((r.data as any)?.guards?.BACKUP_REQUIRED).toBe(true);
    expect(r.message).toMatch(/sans backup frais/i);
    // Purge poursuivie : ligne année supprimée en dernier malgré l'échec backup.
    expect(flat(calls, 'YearRepartitionEntity')).toEqual([5]);
  });

  it('annuaire profs conservé par défaut, assignments(C) purgés ; audit avec backupId/counts/Z/W', async () => {
    const { calls, mockDS } = mockDs({
      assignments: [{ id: 501, schoolYear: '2026-2027', professorId: 61 }],
      professors: [{ id: 61, matricule: 'PRF-61', created_at: new Date('2026-09-10') }],
    });
    (global as any).localBackupService = {
      createBackup: vi.fn(async () => ({ success: true, data: { id: 'pre-test.zip' }, error: null })),
    };
    const record = vi.fn(async () => undefined);
    (global as any).auditLogService = { record };
    const svc = await loadService(mockDS);
    const r = await svc.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(r.success).toBe(true);
    expect(flat(calls, 'TeachingAssignmentEntity')).toEqual([501]);
    expect(calls['ProfessorEntity'] ?? []).toHaveLength(0);
    expect((r.data as any)?.backupId).toBe('pre-test.zip');
    expect(record).toHaveBeenCalledTimes(1);
    const input = (record.mock.calls as any[][])[0]![0] as any;
    expect(input.action).toBe('delete');
    expect(input.targetEntity).toBe('YearRepartition');
    expect(input.metadata?.backupId).toBe('pre-test.zip');
    expect(input.metadata?.configCounts).toBeDefined();
    expect(input.metadata?.originIds).toBeDefined();
    expect(input.metadata?.inherited).toBeDefined();
    expect(r.message).toMatch(/Annuaire professeurs conservé/);
  });

  it('contrat backupId : fourni → réutilisé sans backup redondant ; sans → backup auto', async () => {
    // Cas A : payload objet { id, confirmYear, backupId } (contrat frontend) → réutilisé.
    const seedA = {
      assignments: [{ id: 501, schoolYear: '2026-2027', professorId: 61 }],
      professors: [{ id: 61, matricule: 'PRF-61', created_at: new Date('2026-09-10') }],
    };
    const mA = mockDs(seedA);
    const createBackupA = vi.fn(async () => ({ success: true, data: { id: 'auto-should-not-happen.zip' }, error: null }));
    (global as any).localBackupService = { createBackup: createBackupA };
    const svcA = await loadService(mA.mockDS);
    const rA = await svcA.deleteYearRepartition({ id: 5, confirmYear: '2026-2027', backupId: 'frontend-backup.zip' });
    expect(rA.success).toBe(true);
    expect((rA.data as any)?.backupId).toBe('frontend-backup.zip');
    expect(createBackupA).not.toHaveBeenCalled();
    expect(flat(mA.calls, 'YearRepartitionEntity')).toEqual([5]);

    // Cas B : sans backupId → backup auto comme aujourd'hui.
    const mB = mockDs(seedA);
    const createBackupB = vi.fn(async () => ({ success: true, data: { id: 'auto-fresh.zip' }, error: null }));
    (global as any).localBackupService = { createBackup: createBackupB };
    const svcB = await loadService(mB.mockDS);
    const rB = await svcB.deleteYearRepartition({ id: 5, confirmYear: '2026-2027' });
    expect(rB.success).toBe(true);
    expect((rB.data as any)?.backupId).toBe('auto-fresh.zip');
    expect(createBackupB).toHaveBeenCalledTimes(1);
    expect(flat(mB.calls, 'YearRepartitionEntity')).toEqual([5]);
  });

  it('preview == exécution (configCounts/dataCounts/élèves/profs/gardes identiques)', async () => {
    const seed = {
      configs: [{ id: 1, classId: '27', schoolYear: '2026-2027', level: 'SECONDAIRE' }],
      customs: [{ id: 51, gradeId: 27, schoolYear: '2026-2027', name: 'Custom S' }],
      students: [
        { id: 101, schoolYear: '2026-2027', isNew: true, created_at: new Date('2026-10-02'), matricule: 'ES-S260001' },
        { id: 102, schoolYear: '2026-2027', isNew: false, created_at: new Date('2026-10-03'), matricule: 'ES-S250009' },
        { id: 100, schoolYear: '2025-2026', isNew: false, created_at: new Date('2025-10-01'), matricule: 'ES-S250009' },
      ],
      payments: [{ id: 201, schoolYear: '2026-2027', studentId: 101 }],
      assignments: [{ id: 501, schoolYear: '2026-2027', professorId: 61 }],
      professors: [{ id: 61, matricule: 'PRF-61', created_at: new Date('2024-01-10') }],
    };
    const m1 = mockDs(seed);
    const svc1 = await loadService(m1.mockDS);
    const preview = await svc1.previewDeleteYear(5);
    expect(preview.success).toBe(true);

    const m2 = mockDs(seed);
    const svc2 = await loadService(m2.mockDS);
    const exec = await svc2.deleteYearRepartition(5, { confirmYear: '2026-2027' });
    expect(exec.success).toBe(true);
    expect((exec.data as any)?.configCounts).toEqual((preview.data as any)?.configCounts);
    expect((exec.data as any)?.dataCounts).toEqual((preview.data as any)?.dataCounts);
    expect((exec.data as any)?.students).toEqual((preview.data as any)?.students);
    expect((exec.data as any)?.professors).toEqual((preview.data as any)?.professors);
    expect((exec.data as any)?.guards?.SCHOLARSHIPS_EXIST).toBe((preview.data as any)?.guards?.SCHOLARSHIPS_EXIST);
    expect((exec.data as any)?.guards?.ORPHAN_YEAR).toBe((preview.data as any)?.guards?.ORPHAN_YEAR);
  });

  it('réinscrit (audit reEnroll) jamais classé origine même si isNew + date OK', async () => {
    const { mockDS } = mockDs({
      students: [
        { id: 111, schoolYear: '2026-2027', isNew: true, created_at: new Date('2026-10-02'), matricule: 'ES-S260050' },
      ],
      auditLogs: [
        { id: 1, targetEntity: 'Student', targetId: '111', summary: "Réinscription de l'élève en 2026-2027", metadata: { schoolYear: '2026-2027', prevSchoolYear: '2025-2026' } },
      ],
    });
    const svc = await loadService(mockDS);
    const p = await svc.previewDeleteYear(5);
    expect(p.success).toBe(true);
    // Pas d'origine (audit reEnroll) ; pas d'ORPHAN (origine audit 2025-2026 + année ouverte).
    expect((p.data as any)?.students?.originIds).toEqual([]);
    expect((p.data as any)?.students?.inherited).toEqual([{ id: 111, origin: '2025-2026' }]);
    expect((p.data as any)?.guards?.ORPHAN_YEAR).toBe(false);
  });

  it('confirmYear accepte le libellé UI "SUPPRIMER 2026-2027" ; libellé faux → CONFIRMATION_REQUIRED', async () => {
    // Libellé UI exact → success (mocks uniquement, jamais de DB réelle).
    const mOk = mockDs({});
    const svcOk = await loadService(mOk.mockDS);
    const ok = await svcOk.deleteYearRepartition(5, { confirmYear: 'SUPPRIMER 2026-2027' });
    expect(ok.success).toBe(true);
    expect(ok.error).toBeNull();
    expect(flat(mOk.calls, 'YearRepartitionEntity')).toEqual([5]);

    // Préfixe insensible à la casse → success également.
    const mLow = mockDs({});
    const svcLow = await loadService(mLow.mockDS);
    const low = await svcLow.deleteYearRepartition(5, { confirmYear: 'supprimer 2026-2027' });
    expect(low.success).toBe(true);

    // Libellé faux (mauvaise année) → CONFIRMATION_REQUIRED, rien écrit.
    const mKo = mockDs({});
    const svcKo = await loadService(mKo.mockDS);
    const ko = await svcKo.deleteYearRepartition(5, { confirmYear: 'SUPPRIMER 2025-2026' });
    expect(ko.success).toBe(false);
    expect(ko.error).toBe('CONFIRMATION_REQUIRED');
    for (const k of Object.keys(mKo.calls)) expect(mKo.calls[k]).toHaveLength(0);
  });
});
