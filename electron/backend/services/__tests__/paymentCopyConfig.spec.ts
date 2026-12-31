import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-copy-config') },
}));

import { AppDataSource } from '../../../data-source';
import { canonicalForDate } from '../../lib/schoolYear';

/**
 * QA payment:copyConfigWithoutPrices — COPIE INTÉGRALE par défaut (prix inclus + custom).
 * - bourse copiée (allowScholarship/percentages/criteria), prix recopiés par défaut ;
 *   resetPrices=true opt-in restaure l'ancien mode reset à 0
 * - EMPTY_SOURCE si pas de config source, ALREADY_CONFIGURED si cible
 *   configurée et !overwrite, VALIDATION si source==cible
 * - tranches dupliquées (montants recopiés sauf resetPrices, entries start/end),
 *   fee_items gradeId→gradeId (montants recopiés sauf resetPrices,
 *   idempotence name|gradeId), customs (gradeId, schoolYear) recopiés,
 *   jamais payments/scholarships
 */
describe('payment:copyConfigWithoutPrices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function loadService() {
    const { PaymentService } = await import('../paymentService');
    return new PaymentService();
  }

  function mockCopyDs(seed: {
    grades?: any[];
    configs?: any[];
    annuals?: any[];
    fees?: any[];
    customs?: any[];
  } = {}) {
    const canon = canonicalForDate(new Date());
    const store: any = {
      grades: seed.grades ?? [
        { id: 1, name: 'CP', level: 'PRIMAIRE' },
        { id: 2, name: 'CE1', level: 'PRIMAIRE' },
        { id: 3, name: '6ème', level: 'SECONDAIRE' },
      ],
      configs: seed.configs ?? [],
      annuals: seed.annuals ?? [],
      tranches: [] as any[],
      entries: [] as any[],
      fees: seed.fees ?? [],
      customs: seed.customs ?? [],
    };
    let seq = 1000;
    const nextId = () => ++seq;

    // Rétro-compat test : gère les opérateurs TypeORM (In([...])) utilisés par le
    // scope année-stricte (where: { schoolYear: In(sys) }) en plus de l'égalité brute.
    const matchWhere = (row: any, where: any) => {
      if (!where) return true;
      return Object.entries(where).every(([k, v]: any) => {
        const cell = (row as any)?.[k];
        // FindOperator In : { type: 'in', value: [...] } ou toJSON équivalent.
        if (v != null && typeof v === 'object') {
          const t = String((v as any)?.type ?? '').toLowerCase();
          const vals = (v as any)?.value ?? (v as any)?._value ?? (v as any)?.values;
          if (t === 'in' && Array.isArray(vals)) return vals.map(String).includes(String(cell ?? ''));
          if (Array.isArray(vals) && (t.includes('in') || t === '')) {
            // Heuristique : objet enveloppant un tableau = IN.
            try { if (vals.map(String).includes(String(cell ?? ''))) return true; } catch { /* fallthrough */ }
          }
        }
        return String(cell ?? '') === String((v as any) ?? '');
      });
    };

    const cfgRepo = {
      find: vi.fn(async (opts: any = {}) => {
        const where = (opts as any)?.where;
        if (!where) return [...store.configs];
        return store.configs.filter((c: any) => matchWhere(c, where));
      }),
      findOne: vi.fn(async ({ where }: any) => store.configs.find((c: any) => matchWhere(c, where)) ?? null),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => {
        if (x?.id != null) {
          const i = store.configs.findIndex((c: any) => c.id === x.id);
          if (i >= 0) store.configs[i] = { ...x };
          else store.configs.push({ ...x });
          return { ...x };
        }
        const saved = { ...x, id: nextId() };
        store.configs.push(saved);
        return saved;
      }),
    };
    const gradeRepo = {
      find: vi.fn(async () => [...store.grades]),
      findOne: vi.fn(async ({ where }: any) => store.grades.find((g: any) => matchWhere(g, where)) ?? null),
    };
    const annualRepo = {
      find: vi.fn(async () => store.annuals),
      findOne: vi.fn(async () => null),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => {
        if (x?.id != null) {
          const i = store.annuals.findIndex((a: any) => a.id === x.id);
          if (i >= 0) { store.annuals[i] = x; return x; }
        }
        const saved = { ...x, id: nextId() };
        if (!Array.isArray(saved.tranches)) saved.tranches = [];
        store.annuals.push(saved);
        return saved;
      }),
    };
    const tranchRepo = {
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => {
        const saved = { ...x, id: nextId(), entries: [] as any[] };
        store.tranches.push(saved);
        const parent = x?.paymentAnnualConfig;
        if (parent && Array.isArray(parent.tranches) && !parent.tranches.includes(saved)) {
          parent.tranches.push(saved);
        }
        return saved;
      }),
      delete: vi.fn(async (id: any) => {
        store.tranches = store.tranches.filter((t: any) => t.id !== id);
        for (const a of store.annuals) a.tranches = (a.tranches ?? []).filter((t: any) => t.id !== id);
        return { affected: 1 };
      }),
    };
    const entryRepo = {
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => {
        const saved = { ...x, id: nextId() };
        store.entries.push(saved);
        const parent = x?.tranchConfig;
        if (parent && Array.isArray(parent.entries)) parent.entries.push(saved);
        return saved;
      }),
      delete: vi.fn(async (id: any) => {
        store.entries = store.entries.filter((e: any) => e.id !== id);
        return { affected: 1 };
      }),
    };
    const feeRepo = {
      find: vi.fn(async ({ where }: any) => {
        if (where?.gradeId != null) return store.fees.filter((f: any) => Number(f.gradeId) === Number(where.gradeId));
        return [...store.fees];
      }),
      findOne: vi.fn(async ({ where }: any) => store.fees.find((f: any) => matchWhere(f, where)) ?? null),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => {
        if (x?.id != null) {
          const i = store.fees.findIndex((f: any) => f.id === x.id);
          if (i >= 0) { store.fees[i] = { ...x }; return { ...x }; }
        }
        const saved = { ...x, id: nextId() };
        store.fees.push(saved);
        return saved;
      }),
    };
    const generic = () => ({
      findOne: vi.fn(async () => null),
      find: vi.fn(async () => []),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => ({ ...x, id: x?.id ?? nextId() })),
      delete: vi.fn(async () => ({ affected: 0 })),
    });
    const customRepo = {
      find: vi.fn(async (opts: any = {}) => {
        const where = (opts as any)?.where;
        if (!where) return [...store.customs];
        return store.customs.filter((c: any) => matchWhere(c, where));
      }),
      findOne: vi.fn(async ({ where }: any) => store.customs.find((c: any) => matchWhere(c, where)) ?? null),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => {
        if (x?.id != null) {
          const i = store.customs.findIndex((c: any) => c.id === x.id);
          if (i >= 0) { store.customs[i] = { ...x }; return { ...x }; }
        }
        const saved = { ...x, id: nextId() };
        store.customs.push(saved);
        return saved;
      }),
    };
    const byName = (entity: any) => {
      const n = entity?.name ?? '';
      if (n === 'GradeEntity') return gradeRepo;
      if (n === 'PaymentConfigEntity') return cfgRepo;
      if (n === 'PaymentAnnualConfigEntity') return annualRepo;
      if (n === 'TranchConfigEntity') return tranchRepo;
      if (n === 'TrancheEntryEntity') return entryRepo;
      if (n === 'FeeItemEntity') return feeRepo;
      if (n === 'CustomPaymentConfigEntity') return customRepo;
      return generic();
    };
    const mockDS: any = {
      isInitialized: true,
      getRepository: vi.fn((entity: any) => byName(entity)),
      transaction: vi.fn(async (cb: any) => cb({ getRepository: vi.fn((e: any) => byName(e)) })),
    };
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDS);
    vi.spyOn(AppDataSource, 'initialize').mockResolvedValue(mockDS);
    return { mockDS, store, canon };
  }

  it('copie intégrale par défaut : bourse + prix recopiés (année canon, level cible)', async () => {
    const { store, canon } = mockCopyDs({
      configs: [{
        id: 10, classId: '1', className: 'CP', schoolYear: canonicalForDate(new Date()),
        annualAmount: 500000, inscriptionFee: 50000, reInscriptionFee: 40000,
        allowScholarship: true, scholarshipPercentages: [10, 25], scholarshipCriteria: 'orphelin',
      }],
    });
    const svc = await loadService();
    // Anciens appels sans flags = copie totale désormais.
    const r = await svc.copyConfigWithoutPrices({
      sourceClassId: '1', targetClassIds: ['2', '3'],
      copyTranches: false, copyFeeItems: false,
    } as any);
    expect(r.success).toBe(true);
    expect((r.data as any)?.schoolYear).toBe(canon);
    expect((r.data as any)?.resetPrices).toBe(false);
    const t2 = store.configs.find((c: any) => c.classId === '2');
    const t3 = store.configs.find((c: any) => c.classId === '3');
    expect(t2).toBeTruthy();
    expect(t3).toBeTruthy();
    for (const t of [t2, t3]) {
      expect(t.annualAmount).toBe(500000);
      expect(t.inscriptionFee).toBe(50000);
      expect(t.reInscriptionFee).toBe(40000);
      expect(t.allowScholarship).toBe(true);
      expect(t.scholarshipPercentages).toEqual([10, 25]);
      expect(t.scholarshipCriteria).toBe('orphelin');
      expect(t.schoolYear).toBe(canon);
      expect(t.remote_id).toBeNull();
    }
    expect(t2.className).toBe('CE1');
    expect(t2.level).toBe('PRIMAIRE');
    expect(t3.level).toBe('SECONDAIRE');
  });

  it('resetPrices=true opt-in : ancien mode sans prix (reset à 0)', async () => {
    const { store, canon } = mockCopyDs({
      configs: [{
        id: 10, classId: '1', className: 'CP', schoolYear: canonicalForDate(new Date()),
        annualAmount: 500000, inscriptionFee: 50000, reInscriptionFee: 40000,
        allowScholarship: true, scholarshipPercentages: [10, 25], scholarshipCriteria: 'orphelin',
      }],
    });
    void canon;
    const svc = await loadService();
    const r = await svc.copyConfigWithoutPrices({
      sourceClassId: '1', targetClassIds: ['2'],
      resetPrices: true, copyTranches: false, copyFeeItems: false, copyCustom: false,
    } as any);
    expect(r.success).toBe(true);
    expect((r.data as any)?.resetPrices).toBe(true);
    const t2 = store.configs.find((c: any) => c.classId === '2');
    expect(t2.annualAmount).toBe(0);
    expect(t2.inscriptionFee).toBe(0);
    expect(t2.reInscriptionFee).toBe(0);
    expect(t2.allowScholarship).toBe(true);
  });

  it('fallback legacy source (sans schoolYear) accepté', async () => {
    const { store } = mockCopyDs({
      configs: [{
        id: 11, classId: '1', className: 'CP', schoolYear: null,
        annualAmount: 9000, inscriptionFee: 100, reInscriptionFee: 90,
        allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '',
      }],
    });
    const svc = await loadService();
    const r = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['2'], copyTranches: false, copyFeeItems: false } as any);
    expect(r.success).toBe(true);
    expect(store.configs.find((c: any) => c.classId === '2')).toBeTruthy();
  });

  it('sans config source → EMPTY_SOURCE', async () => {
    mockCopyDs({ configs: [] });
    const svc = await loadService();
    const r = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['2'] } as any);
    expect(r.success).toBe(false);
    expect(r.error).toBe('EMPTY_SOURCE');
  });

  it('source == cible → VALIDATION ; grade inconnu → GRADE_NOT_FOUND', async () => {
    mockCopyDs();
    const svc = await loadService();
    const r1 = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['1', '2'] } as any);
    expect(r1.success).toBe(false);
    expect(r1.error).toBe('VALIDATION');
    const r2 = await svc.copyConfigWithoutPrices({ sourceClassId: '999', targetClassIds: ['2'] } as any);
    expect(r2.success).toBe(false);
    expect(r2.error).toBe('GRADE_NOT_FOUND');
    const r3 = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['888'] } as any);
    expect(r3.success).toBe(false);
    expect(r3.error).toBe('GRADE_NOT_FOUND');
  });

  it('cible déjà configurée → ALREADY_CONFIGURED sauf overwrite=true', async () => {
    const canon = canonicalForDate(new Date());
    const { store } = mockCopyDs({
      configs: [
        { id: 10, classId: '1', schoolYear: canon, annualAmount: 1, inscriptionFee: 1, reInscriptionFee: 1, allowScholarship: true, scholarshipPercentages: [50], scholarshipCriteria: 'x' },
        { id: 20, classId: '2', schoolYear: canon, annualAmount: 5, inscriptionFee: 5, reInscriptionFee: 5, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' },
      ],
    });
    const svc = await loadService();
    const blocked = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['2'] } as any);
    expect(blocked.success).toBe(false);
    expect(blocked.error).toBe('ALREADY_CONFIGURED');
    const ok = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['2'], overwrite: true, copyTranches: false, copyFeeItems: false } as any);
    expect(ok.success).toBe(true);
    const t2 = store.configs.find((c: any) => c.classId === '2');
    // Copie intégrale : prix source recopiés (source annualAmount=1).
    expect(t2.annualAmount).toBe(1);
    expect(t2.inscriptionFee).toBe(1);
    expect(t2.reInscriptionFee).toBe(1);
    expect(t2.allowScholarship).toBe(true);
    expect(t2.scholarshipPercentages).toEqual([50]);
  });

  it('overwrite + resetPrices=true : prix remis à 0 à la demande', async () => {
    const canon = canonicalForDate(new Date());
    const { store } = mockCopyDs({
      configs: [
        { id: 10, classId: '1', schoolYear: canon, annualAmount: 1, inscriptionFee: 1, reInscriptionFee: 1, allowScholarship: true, scholarshipPercentages: [50], scholarshipCriteria: 'x' },
        { id: 20, classId: '2', schoolYear: canon, annualAmount: 5, inscriptionFee: 5, reInscriptionFee: 5, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' },
      ],
    });
    const svc = await loadService();
    const ok = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['2'], overwrite: true, resetPrices: true, copyTranches: false, copyFeeItems: false } as any);
    expect(ok.success).toBe(true);
    const t2 = store.configs.find((c: any) => c.classId === '2');
    expect(t2.annualAmount).toBe(0);
    expect(t2.allowScholarship).toBe(true);
  });

  it('copyTranches : structure dupliquée, montants recopiés (resetPrices=true → 0), entries conservées', async () => {
    const canon = canonicalForDate(new Date());
    const { store } = mockCopyDs({
      configs: [{ id: 10, classId: '1', schoolYear: canon, annualAmount: 100, inscriptionFee: 10, reInscriptionFee: 9, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' }],
      annuals: [{
        id: 20, schoolYear: canon, grade: { id: 1 }, trancheCount: 2, remote_id: null,
        tranches: [
          { id: 30, tranchName: 'T1', tranchMonthCount: 3, amount: 60000, schoolYear: canon, entries: [{ id: 40, startDate: '2025-10-01', endDate: '2025-12-31' }] },
          { id: 31, tranchName: 'T2', tranchMonthCount: 4, amount: 40000, schoolYear: canon, entries: [{ id: 41, startDate: '2026-01-01', endDate: '2026-04-30' }] },
        ],
      }],
    });
    const svc = await loadService();
    const r = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['2'], copyTranches: true, copyFeeItems: false } as any);
    expect(r.success).toBe(true);
    expect((r.data as any)?.copiedTranches).toBe(2);
    const targetAnnual = store.annuals.find((a: any) => Number(a?.grade?.id ?? a?.gradeId) === 2);
    expect(targetAnnual).toBeTruthy();
    expect(targetAnnual.schoolYear).toBe(canon);
    expect(targetAnnual.tranches).toHaveLength(2);
    // Copie intégrale : montants source recopiés.
    const byName = new Map(targetAnnual.tranches.map((t: any) => [t.tranchName, t]));
    expect((byName.get('T1') as any)?.amount).toBe(60000);
    expect((byName.get('T2') as any)?.amount).toBe(40000);
    for (const t of targetAnnual.tranches) {
      expect(t.remote_id).toBeNull();
      expect(t.entries).toHaveLength(1);
    }
    const names = targetAnnual.tranches.map((t: any) => t.tranchName).sort();
    expect(names).toEqual(['T1', 'T2']);
  });

  it('copyTranches + resetPrices=true : montants remis à 0', async () => {
    const canon = canonicalForDate(new Date());
    const { store } = mockCopyDs({
      configs: [{ id: 10, classId: '1', schoolYear: canon, annualAmount: 100, inscriptionFee: 10, reInscriptionFee: 9, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' }],
      annuals: [{
        id: 20, schoolYear: canon, grade: { id: 1 }, trancheCount: 1, remote_id: null,
        tranches: [{ id: 30, tranchName: 'T1', tranchMonthCount: 3, amount: 60000, schoolYear: canon, entries: [] }],
      }],
    });
    const svc = await loadService();
    const r = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['2'], resetPrices: true, copyTranches: true, copyFeeItems: false } as any);
    expect(r.success).toBe(true);
    const targetAnnual = store.annuals.find((a: any) => Number(a?.grade?.id ?? a?.gradeId) === 2);
    expect(targetAnnual.tranches[0]?.amount).toBe(0);
  });

  it('copyTranches : annual cible existant → skip si !overwrite', async () => {
    const canon = canonicalForDate(new Date());
    mockCopyDs({
      configs: [
        { id: 10, classId: '1', schoolYear: canon, annualAmount: 0, inscriptionFee: 0, reInscriptionFee: 0, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' },
      ],
      annuals: [
        { id: 20, schoolYear: canon, grade: { id: 1 }, trancheCount: 1, tranches: [{ id: 30, tranchName: 'T1', tranchMonthCount: 2, amount: 100, entries: [] }] },
        { id: 21, schoolYear: canon, grade: { id: 3 }, trancheCount: 1, tranches: [{ id: 32, tranchName: 'OLD', tranchMonthCount: 1, amount: 0, entries: [] }] },
      ],
    });
    const svc = await loadService();
    // cible 3 : pas de config payment → overwrite non requis pour annual skip.
    // On ajoute la config cible 3 pour passer le pré-contrôle ? Non : sans config,
    // la copie crée la config puis skip les tranches (annual existant, !overwrite).
    const r = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['3'], copyTranches: true, copyFeeItems: false } as any);
    expect(r.success).toBe(true);
    expect((r.data as any)?.skippedTranches).toBe(1);
    expect((r.data as any)?.copiedTranches).toBe(0);
  });

  it('copyFeeItems : gradeId→gradeId, montants recopiés, idempotent name|gradeId', async () => {
    const canon = canonicalForDate(new Date());
    const { store } = mockCopyDs({
      configs: [{ id: 10, classId: '1', schoolYear: canon, annualAmount: 0, inscriptionFee: 0, reInscriptionFee: 0, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' }],
      fees: [
        { id: 50, name: 'Cantine', category: 'resto', gradeId: 1, schoolYear: canon, amount: 15000, isActive: true },
        { id: 51, name: 'Transport', gradeId: 1, schoolYear: canon, amount: 8000, isActive: true },
      ],
    });
    const svc = await loadService();
    const r1 = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['2'], copyTranches: false, copyFeeItems: true } as any);
    expect(r1.success).toBe(true);
    expect((r1.data as any)?.copiedFeeItems).toBe(2);
    const copied = store.fees.filter((f: any) => Number(f.gradeId) === 2);
    expect(copied).toHaveLength(2);
    // Copie intégrale : montants source recopiés.
    expect(copied.find((f: any) => f.name === 'Cantine')?.amount).toBe(15000);
    expect(copied.find((f: any) => f.name === 'Transport')?.amount).toBe(8000);
    for (const f of copied) {
      expect(f.schoolYear).toBe(canon);
      expect(f.remote_id).toBeNull();
    }
    // Rejeu sans overwrite → skip idempotent (pas de doublon).
    const r2 = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['2'], overwrite: false, copyTranches: false, copyFeeItems: true } as any);
    expect(r2.success).toBe(false);
    expect(r2.error).toBe('ALREADY_CONFIGURED');
    expect(store.fees.filter((f: any) => Number(f.gradeId) === 2)).toHaveLength(2);
  });

  it('copyFeeItems + resetPrices=true : montants remis à 0', async () => {
    const canon = canonicalForDate(new Date());
    const { store } = mockCopyDs({
      configs: [{ id: 10, classId: '1', schoolYear: canon, annualAmount: 0, inscriptionFee: 0, reInscriptionFee: 0, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' }],
      fees: [{ id: 50, name: 'Cantine', category: 'resto', gradeId: 1, schoolYear: canon, amount: 15000, isActive: true }],
    });
    const svc = await loadService();
    const r = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['2'], resetPrices: true, copyTranches: false, copyFeeItems: true } as any);
    expect(r.success).toBe(true);
    expect(store.fees.find((f: any) => Number(f.gradeId) === 2)?.amount).toBe(0);
  });

  it('copyCustom (défaut true) : échéancier + imputation + priorité recopiés ; skip si !overwrite, écrasement si overwrite', async () => {
    const canon = canonicalForDate(new Date());
    const { store } = mockCopyDs({
      configs: [{ id: 10, classId: '1', schoolYear: canon, annualAmount: 100, inscriptionFee: 10, reInscriptionFee: 9, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' }],
      customs: [{
        id: 70, gradeId: 1, name: 'Custom CP', paymentType: 'monthly', schoolYear: canon,
        monthlyConfig: JSON.stringify({ numberOfMonths: 10, paymentImputationOrder: 'LAST_FIRST' }),
        installmentConfig: null, customSchedule: null, totalAnnualAmount: 500000, isDefault: true,
      }],
    });
    const svc = await loadService();
    // Copie totale par défaut (sans flags copyCustom) → custom recopié.
    const r = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['2'], copyTranches: false, copyFeeItems: false } as any);
    expect(r.success).toBe(true);
    expect((r.data as any)?.copiedCustomConfigs).toBe(1);
    const copied = store.customs.find((c: any) => Number(c.gradeId) === 2);
    expect(copied).toBeTruthy();
    expect(copied.schoolYear).toBe(canon);
    expect(copied.name).toBe('Custom CP');
    expect(JSON.parse(copied.monthlyConfig)?.paymentImputationOrder).toBe('LAST_FIRST');
    expect(Number(copied.totalAnnualAmount)).toBe(500000);
    expect(copied.remote_id).toBeNull();
    // copyCustom=false → pas de custom copié.
    const rSkip = await svc.copyConfigWithoutPrices({ sourceClassId: '1', targetClassIds: ['3'], copyTranches: false, copyFeeItems: false, copyCustom: false } as any);
    expect(rSkip.success).toBe(true);
    expect((rSkip.data as any)?.copiedCustomConfigs ?? 0).toBe(0);
    expect(store.customs.find((c: any) => Number(c.gradeId) === 3)).toBeFalsy();
  });

  it('saveConfig scopé année : 2e save même clé écrase en place (id préservé), overwrite no-op, année distincte = 2e ligne', async () => {
    const canon = canonicalForDate(new Date());
    const { store } = mockCopyDs({
      configs: [
        { id: 10, classId: '1', schoolYear: canon, annualAmount: 100, inscriptionFee: 10, reInscriptionFee: 9, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' },
      ],
    });
    const svc = await loadService();
    // SAVE ÉCRASE TOUJOURS : 2e save même clé SANS overwrite → écrase en place.
    const second = await svc.saveConfig({ classId: '1', schoolYear: canon, annualAmount: 1, inscriptionFee: 1, reInscriptionFee: 1, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' } as any);
    expect(second.success).toBe(true);
    expect((second.data as any)?.id).toBe(10);
    expect((second.data as any)?.annualAmount).toBe(1);
    expect((second.data as any)?.schoolYear).toBe(canon);
    expect(store.configs).toHaveLength(1);
    const ok = await svc.saveConfig({ classId: ' 1 ', schoolYear: canon, annualAmount: 2, inscriptionFee: 2, reInscriptionFee: 2, allowScholarship: true, scholarshipPercentages: [10], scholarshipCriteria: 'x', overwrite: true } as any);
    expect(ok.success).toBe(true);
    expect((ok.data as any)?.id).toBe(10);
    expect((ok.data as any)?.classId).toBe('1');
    expect((ok.data as any)?.schoolYear).toBe(canon);
    expect((ok.data as any)?.annualAmount).toBe(2);
    expect(store.configs).toHaveLength(1);
    // Année distincte = 2e ligne (pas de doublon).
    const other = await svc.saveConfig({ classId: '1', schoolYear: '2030-2031', annualAmount: 3, inscriptionFee: 3, reInscriptionFee: 3, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' } as any);
    expect(other.success).toBe(true);
    expect(store.configs).toHaveLength(2);
  });

  it('saveConfig : VALIDATION gradeId non-entier / schoolYear non-canon', async () => {
    mockCopyDs({ configs: [] });
    const svc = await loadService();
    const badGrade = await svc.saveConfig({ classId: 'CP', schoolYear: '2025-2026', annualAmount: 0, inscriptionFee: 0, reInscriptionFee: 0, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' } as any);
    expect(badGrade.success).toBe(false);
    expect(badGrade.error).toBe('VALIDATION');
    const badYear = await svc.saveConfig({ classId: '1', schoolYear: 'nawak', annualAmount: 0, inscriptionFee: 0, reInscriptionFee: 0, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' } as any);
    expect(badYear.success).toBe(false);
    expect(badYear.error).toBe('VALIDATION');
  });

  it('saveConfig : contrainte UNIQUE catchée → rejouée en upsert, jamais ALREADY_CONFIGURED', async () => {
    const { AppDataSource: ADS } = await import('../../../data-source');
    const failing: any = {
      findOne: async () => null,
      find: async () => [],
      create: (x: any) => ({ ...x }),
      save: async () => { throw new Error('UNIQUE constraint failed: payment_configs.classId, payment_configs.schoolYear'); },
    };
    const generic = () => ({ findOne: async () => null, find: async () => [], create: (x: any) => ({ ...x }), save: async (x: any) => ({ ...x, id: 1 }) });
    const mockDS: any = {
      isInitialized: true,
      getRepository: (entity: any) => (entity?.name === 'PaymentConfigEntity' ? failing : generic()),
      transaction: async (cb: any) => cb({ getRepository: (e: any) => (e?.name === 'PaymentConfigEntity' ? failing : generic()) }),
    };
    vi.spyOn(ADS, 'getInstance').mockReturnValue(mockDS);
    const svc = await loadService();
    const r = await svc.saveConfig({ classId: '1', schoolYear: '2025-2026', annualAmount: 0, inscriptionFee: 0, reInscriptionFee: 0, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' } as any);
    expect(r.success).toBe(false);
    // SAVE ÉCRASE TOUJOURS : le code ne retourne plus jamais ALREADY_CONFIGURED
    // (course UQ sans ligne gagnante relisible → erreur générique, pas de blocage).
    expect(r.error).not.toBe('ALREADY_CONFIGURED');
  });

  it('saveConfig UQ implicite : sans schoolYear → re-résout année courante et écrase gagnant', async () => {
    const canon = canonicalForDate(new Date());
    const { AppDataSource: ADS } = await import('../../../data-source');
    let saveCalls = 0;
    const winner = { id: 99, classId: '1', schoolYear: canon, annualAmount: 5, inscriptionFee: 5, reInscriptionFee: 5, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' };
    const cfgRepo: any = {
      findOne: vi.fn(async ({ where }: any) => {
        // Try principal : course simulée (rien vu) ; catch : gagnant relisible.
        if (saveCalls === 0) return null;
        if (String((where as any)?.classId) === '1' && String((where as any)?.schoolYear) === canon) return { ...winner };
        return null;
      }),
      find: vi.fn(async () => []),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => {
        saveCalls++;
        if (saveCalls === 1) throw new Error('UNIQUE constraint failed: payment_configs.classId, payment_configs.schoolYear');
        return { ...x, id: 99 };
      }),
    };
    const generic = () => ({ findOne: async () => null, find: async () => [], create: (x: any) => ({ ...x }), save: async (x: any) => ({ ...x, id: 1 }) });
    const mockDS: any = {
      isInitialized: true,
      getRepository: (entity: any) => (entity?.name === 'PaymentConfigEntity' ? cfgRepo : generic()),
      transaction: async (cb: any) => cb({ getRepository: (e: any) => (e?.name === 'PaymentConfigEntity' ? cfgRepo : generic()) }),
    };
    vi.spyOn(ADS, 'getInstance').mockReturnValue(mockDS);
    const svc = await loadService();
    // Payload SANS schoolYear (implicite) → le catch doit re-résoudre l'année
    // courante au lieu du CONFLICT générique, comme le try principal.
    const r = await svc.saveConfig({ classId: '1', annualAmount: 7, inscriptionFee: 7, reInscriptionFee: 7, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' } as any);
    expect(r.success).toBe(true);
    expect((r.data as any)?.id).toBe(99);
    expect((r.data as any)?.schoolYear).toBe(canon);
    expect(String((r as any)?.message ?? '')).toMatch(/mise à jour/i);
  });

  it('coexistence custom→normal : custom (gradeId, année) ne bloque plus saveConfig (MONTANTS vs ÉCHÉANCIER)', async () => {
    const canon = canonicalForDate(new Date());
    const { AppDataSource: ADS } = await import('../../../data-source');
    const rows: any[] = [];
    const cfgRepo: any = {
      findOne: async ({ where }: any) => rows.find((c: any) => String(c.classId) === String((where as any)?.classId) && String(c.schoolYear) === String((where as any)?.schoolYear)) ?? (where?.id != null ? rows.find((c: any) => Number(c.id) === Number(where.id)) ?? null : null),
      find: async () => [...rows],
      create: (x: any) => ({ ...x }), save: async (x: any) => { const saved = { ...x, id: (x as any)?.id ?? 99 }; const i = rows.findIndex((c: any) => Number(c.id) === Number(saved.id)); if (i >= 0) rows[i] = saved; else rows.push(saved); return saved; },
    };
    const customRepo: any = {
      findOne: async () => ({ id: 7, gradeId: 2, schoolYear: canon }),
      find: async () => [], create: (x: any) => ({ ...x }), save: async (x: any) => ({ ...x, id: 7 }),
    };
    const mockDS: any = {
      isInitialized: true,
      getRepository: (entity: any) => {
        if (entity?.name === 'PaymentConfigEntity') return cfgRepo;
        if (entity?.name === 'CustomPaymentConfigEntity') return customRepo;
        return { findOne: async () => null, find: async () => [] };
      },
      transaction: async (cb: any) => cb({ getRepository: (e: any) => mockDS.getRepository(e) }),
    };
    vi.spyOn(ADS, 'getInstance').mockReturnValue(mockDS);
    const svc = await loadService();
    // Coexistence autorisée : la custom (ÉCHÉANCIER) ne bloque pas la normale (MONTANTS).
    const first = await svc.saveConfig({ classId: '2', schoolYear: canon, annualAmount: 0, inscriptionFee: 0, reInscriptionFee: 0, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' } as any);
    expect(first.success).toBe(true);
    // 2e save INTRA-table (même classId, même année, sans id/overwrite) → écrase en place.
    const dup = await svc.saveConfig({ classId: '2', schoolYear: canon, annualAmount: 7, inscriptionFee: 7, reInscriptionFee: 7, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' } as any);
    expect(dup.success).toBe(true);
    expect((dup.data as any)?.id).toBe((first.data as any)?.id);
    expect((dup.data as any)?.annualAmount).toBe(7);
    const ok = await svc.saveConfig({ classId: '2', schoolYear: canon, annualAmount: 0, inscriptionFee: 0, reInscriptionFee: 0, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '', overwrite: true } as any);
    expect(ok.success).toBe(true);
  });

  it('getConfigs(schoolYear?) : STRICT par année — défaut courante, plus de "tout si vide"', async () => {
    const canon = canonicalForDate(new Date());
    const { store } = mockCopyDs({
      configs: [
        { id: 1, classId: '1', schoolYear: canon, annualAmount: 1, inscriptionFee: 0, reInscriptionFee: 0, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' },
        { id: 2, classId: '2', schoolYear: '2030-2031', annualAmount: 2, inscriptionFee: 0, reInscriptionFee: 0, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' },
      ],
    });
    void store;
    const svc = await loadService();
    // Sans année → année courante (1 ligne), jamais tout.
    const all = await svc.getConfigs();
    expect(all.success).toBe(true);
    expect((all.data as any)).toHaveLength(1);
    expect((all.data as any)[0]?.classId).toBe('1');
    const scoped = await svc.getConfigs(canon);
    expect(scoped.success).toBe(true);
    expect((scoped.data as any)).toHaveLength(1);
    expect((scoped.data as any)[0]?.classId).toBe('1');
    // Année invalide → défaut courante (compat + warn), jamais VALIDATION brutale.
    const bad = await svc.getConfigs('nawak');
    expect(bad.success).toBe(true);
    expect((bad.data as any)).toHaveLength(1);
  });

  it('canal IPC : rôles admin/comptable + unlock frais + audit', async () => {
    const { rolesForChannel } = await import('../../security');
    expect(rolesForChannel('payment:copyConfigWithoutPrices')).toEqual(['admin', 'comptable']);
    const eventsPath = path.resolve(__dirname, '../../../events.ts');
    const src = fs.readFileSync(eventsPath, 'utf8');
    const idx = src.indexOf('protectedHandle("payment:copyConfigWithoutPrices"');
    expect(idx).toBeGreaterThan(-1);
    const block = src.slice(idx, idx + 1200);
    expect(block).toContain('requireAccountingUnlock');
    expect(block).toContain('fresh: true');
    expect(block).toContain('auditFor("payment:copyConfigWithoutPrices"');
  });

  it('saveConfig : édition de sa propre ligne (id) → succès sans overwrite, sans doublon', async () => {
    const canon = canonicalForDate(new Date());
    mockCopyDs({
      configs: [
        { id: 27, classId: '27', schoolYear: canon, annualAmount: 100, inscriptionFee: 10, reInscriptionFee: 9, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' },
      ],
    });
    const svc = await loadService();
    // Cas utilisateur : Modifier la config 27 puis Sauvegarder (payload avec id, sans overwrite).
    const edited = await svc.saveConfig({ id: 27, classId: '27', schoolYear: canon, annualAmount: 200, inscriptionFee: 20, reInscriptionFee: 19, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' } as any);
    expect(edited.success).toBe(true);
    expect(edited.error).toBeNull();
    expect((edited.data as any)?.id).toBe(27);
    expect((edited.data as any)?.annualAmount).toBe(200);
    // 2e save sans id même clé → écrase en place (id préservé).
    const dup = await svc.saveConfig({ classId: '27', schoolYear: canon, annualAmount: 1, inscriptionFee: 1, reInscriptionFee: 1, allowScholarship: false, scholarshipPercentages: [], scholarshipCriteria: '' } as any);
    expect(dup.success).toBe(true);
    expect((dup.data as any)?.id).toBe(27);
    expect((dup.data as any)?.annualAmount).toBe(1);
  });
});
