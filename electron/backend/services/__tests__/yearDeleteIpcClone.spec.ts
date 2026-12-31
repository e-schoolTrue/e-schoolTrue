import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-year-ipc-clone') },
}));

import { YearRepartitionService, toIpcSafe } from '../yearService';

/**
 * Régression Electron "An object could not be cloned" (suppression/aperçu d'année).
 * Contrainte : fichiers electron/ UNIQUEMENT, mocks uniquement (jamais de DB réelle).
 * Les retours IPC yearRepartition:preview-delete / :delete (et voisins) doivent
 * être 100% structured-cloneables : DTO JSON purs (primitives, tableaux, objets
 * simples — ids, libellés, compteurs), jamais d'instance TypeORM, Map/Set, Date,
 * fonction, ni relation chargée.
 */

function mockDs(seed: any = {}) {
  const mkRepo = (name: string, rows: any[] = []) => ({
    find: vi.fn(async () => [...rows]),
    findOne: vi.fn(async ({ where }: any = {}) => {
      if (where && (where as any).id != null)
        return rows.find((r: any) => Number(r?.id) === Number((where as any).id)) ?? null;
      return rows[0] ?? null;
    }),
    delete: vi.fn(async (arg: any) => ({ affected: Array.isArray(arg) ? arg.length : 1 })),
    save: vi.fn(async (x: any) => ({ ...x, id: (x as any)?.id ?? 999 })),
    count: vi.fn(async () => 0),
  });
  const yearRow = {
    id: 5,
    schoolYear: '2026-2027',
    level: 'SECONDAIRE',
    periodConfigurations: [{ name: 'T1', start: new Date('2026-09-01'), end: new Date('2027-06-30') }],
    isCurrent: false,
    status: 'active',
    closedAt: null,
  };
  const yearPrev = {
    id: 4,
    schoolYear: '2025-2026',
    level: 'SECONDAIRE',
    periodConfigurations: [{ name: 'T1', start: new Date('2025-09-01'), end: new Date('2026-06-30') }],
    isCurrent: false,
    status: 'active',
    closedAt: null,
  };
  const repos: Record<string, any> = {
    YearRepartitionEntity: mkRepo('YearRepartitionEntity', seed.years ?? [yearRow, yearPrev]),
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
  return { isInitialized: true, getRepository, transaction: vi.fn(async (cb: any) => cb({ getRepository })) };
}

async function loadService(mockDS: any) {
  const { AppDataSource } = await import('../../../data-source');
  vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDS);
  return new YearRepartitionService();
}

/** Équivalent du sérialiseur IPC Electron : structuredClone strict. */
function assertStructuredClonable(value: unknown, label: string) {
  const cloneFn: ((v: any) => any) | undefined = (globalThis as any).structuredClone;
  if (typeof cloneFn === 'function') {
    let cloned: any;
    expect(() => {
      cloned = (cloneFn as any)(value);
    }, `${label} : structuredClone ne doit pas lever "could not be cloned"`).not.toThrow();
    const back = JSON.parse(JSON.stringify(value));
    expect(back).toEqual(JSON.parse(JSON.stringify(cloned ?? back)));
  }
  // Round-trip JSON : garantit DTO pur (pas de fonction/symbole/circulaire).
  let json: string | undefined;
  expect(() => {
    json = JSON.stringify(value);
  }, `${label} : JSON.stringify ne doit pas lever (circulaire/fonction)`).not.toThrow();
  expect(typeof json).toBe('string');
  return JSON.parse(json as string);
}

/** Aucune valeur non-JSON-pure : Date/Map/Set/fonction/symbole/bigint/prototype custom. */
function assertJsonPure(value: unknown, path = '$', seen = new Set<object>()) {
  if (value == null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return;
  if (typeof value === 'undefined') throw new Error(`${path} : undefined interdit en DTO IPC (utiliser null)`);
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint')
    throw new Error(`${path} : type non clonable (${typeof value})`);
  if (value instanceof Date) throw new Error(`${path} : Date interdite (attendu ISO string)`);
  if (value instanceof Map || value instanceof Set) throw new Error(`${path} : Map/Set interdit`);
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) throw new Error(`${path} : binaire interdit`);
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error(`${path} : référence circulaire`);
    seen.add(value);
    value.forEach((v, i) => assertJsonPure(v, `${path}[${i}]`, seen));
    return;
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
      throw new Error(`${path} : prototype custom (${(value as any)?.constructor?.name ?? '?'}) — instance de classe interdite`);
    if (seen.has(value as object)) throw new Error(`${path} : référence circulaire`);
    seen.add(value as object);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      assertJsonPure(v, `${path}.${k}`, seen);
    }
    return;
  }
  throw new Error(`${path} : valeur inattendue (${typeof value})`);
}

describe('YearService — retours IPC structured-cloneables (preview-delete / delete)', () => {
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

  it('preview-delete : DTO pur, clonable (structuredClone + JSON round-trip)', async () => {
    const svc = await loadService(
      mockDs({
        students: [
          { id: 101, schoolYear: '2026-2027', isNew: true, created_at: new Date('2026-10-02'), matricule: 'ES-S260001' },
          { id: 102, schoolYear: '2026-2027', isNew: false, created_at: new Date('2026-10-03'), matricule: 'ES-S250009' },
          { id: 100, schoolYear: '2025-2026', isNew: false, created_at: new Date('2025-10-01'), matricule: 'ES-S250009' },
        ],
        payments: [{ id: 201, schoolYear: '2026-2027', studentId: 101 }],
      }),
    );
    const r = await svc.previewDeleteYear(5);
    expect(r.success).toBe(true);
    assertStructuredClonable(r, 'previewDeleteYear:success');
    assertJsonPure(r, 'previewDeleteYear:success');
    const d = r.data as any;
    // Shape DTO : ids number[], inherited {id, origin}, compteurs, range ISO strings.
    expect(Array.isArray(d.students.originIds)).toBe(true);
    for (const v of d.students.originIds) expect(typeof v).toBe('number');
    for (const w of d.students.inherited) {
      expect(typeof w.id).toBe('number');
      expect(w.origin == null || typeof w.origin === 'string').toBe(true);
    }
    if (d.range) {
      expect(typeof d.range.start).toBe('string');
      expect(typeof d.range.end).toBe('string');
    }
  });

  it('delete CONFIRMATION_REQUIRED : data=preview clonable, rien écrit', async () => {
    const mockDS = mockDs({
      configs: [{ id: 1, classId: '27', schoolYear: '2026-2027', level: 'SECONDAIRE' }],
    });
    const svc = await loadService(mockDS);
    const r = await svc.deleteYearRepartition(5);
    expect(r.success).toBe(false);
    expect(r.error).toBe('CONFIRMATION_REQUIRED');
    assertStructuredClonable(r, 'deleteYearRepartition:confirmation');
    assertJsonPure(r, 'deleteYearRepartition:confirmation');
  });

  it('delete success (payload objet + counts) : résultat clonable, DTO pur', async () => {
    const mockDS = mockDs({
      students: [
        { id: 101, schoolYear: '2026-2027', isNew: true, created_at: new Date('2026-10-02'), matricule: 'ES-S260001' },
        { id: 102, schoolYear: '2026-2027', isNew: false, created_at: new Date('2026-10-03'), matricule: 'ES-S250009' },
        { id: 100, schoolYear: '2025-2026', isNew: false, created_at: new Date('2025-10-01'), matricule: 'ES-S250009' },
      ],
      payments: [{ id: 201, schoolYear: '2026-2027', studentId: 101 }],
    });
    const svc = await loadService(mockDS);
    // Payload entrant façon handler events.ts (normalisé, counts inclus).
    const r = await svc.deleteYearRepartition({
      id: 5,
      confirmYear: '2026-2027',
      counts: { payments: 1, students: 2 },
      backupId: 'frontend-backup.zip',
    } as any);
    expect(r.success).toBe(true);
    assertStructuredClonable(r, 'deleteYearRepartition:success');
    assertJsonPure(r, 'deleteYearRepartition:success');
    const d = r.data as any;
    expect(typeof d.schoolYear).toBe('string');
    expect(d.level == null || typeof d.level === 'string').toBe(true);
    expect(typeof d.backupId === 'string' || d.backupId === null).toBe(true);
    for (const v of Object.values(d.purged ?? {})) expect(typeof v).toBe('number');
  });

  it('voisin getAll : convertToResponse pur (périodes ISO strings), clonable', async () => {
    const svc = await loadService(mockDs({}));
    const r = await svc.getAllYearRepartitions();
    expect(r.success).toBe(true);
    assertStructuredClonable(r, 'getAllYearRepartitions');
    assertJsonPure(r, 'getAllYearRepartitions');
    for (const y of (r.data as any[]) ?? []) {
      for (const p of y.periodConfigurations ?? []) {
        expect(typeof p.name).toBe('string');
        expect(typeof p.start).toBe('string');
        expect(typeof p.end).toBe('string');
      }
    }
  });

  it('toIpcSafe casse les cycles et convertit Map/Set/Date (filet IPC)', () => {
    const cyclic: any = { a: 1 };
    cyclic.self = cyclic;
    const nasty = {
      when: new Date('2026-09-01T00:00:00.000Z'),
      m: new Map([['k', 1]]),
      s: new Set([1, 2]),
      fn: () => 1,
      nested: { list: [cyclic] },
    };
    const safe = toIpcSafe(nasty as any) as any;
    assertStructuredClonable(safe, 'toIpcSafe');
    assertJsonPure(safe, 'toIpcSafe');
    expect(safe.when).toBe('2026-09-01T00:00:00.000Z');
  });
});
