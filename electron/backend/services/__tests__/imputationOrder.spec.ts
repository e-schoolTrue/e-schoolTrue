import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-imputation') },
}));

import { AppDataSource } from '../../../data-source';
import { ImputationOrder1800000000000 } from '../../../migrations/1800000000000-ImputationOrder';

/**
 * Ordre d'imputation persistant (migration 180) :
 * - DDL : custom_payment_configs + payments.imputation_order (backfill tag)
 *   + positions tranch_config/fee_items, 2e run no-op.
 * - paymentService : custom configs persistées (upsert gradeId+schoolYear),
 *   addPayment écrit la colonne (+ tag compat), paiements ordonnés
 *   created_at ASC, id ASC avec imputationOrder par paiement.
 * - accountingService.receiptGet : colonne d'abord (repli tag) + gradeId +
 *   tranches/feeItems ordonnés par position.
 */

const requireNode = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Volet migration (node:sqlite, sans binaire natif — cf. schema-parity)
// ---------------------------------------------------------------------------

type Db = {
  exec: (sql: string) => void;
  all: (sql: string, params?: unknown[]) => Array<Record<string, unknown>>;
  get: (sql: string, params?: unknown[]) => Record<string, unknown> | undefined;
  close: () => void;
};

function openDb(dbPath: string): Db {
  const { DatabaseSync } = requireNode('node:sqlite') as unknown as {
    DatabaseSync: new (p: string) => {
      exec: (sql: string) => void;
      prepare: (sql: string) => {
        all: (...a: unknown[]) => Array<Record<string, unknown>>;
        get: (...a: unknown[]) => Record<string, unknown> | undefined;
        run: (...a: unknown[]) => unknown;
      };
      close: () => void;
    };
  };
  const db = new DatabaseSync(dbPath);
  return {
    exec: (sql) => db.exec(sql),
    all: (sql, params) => db.prepare(sql).all(...(params ?? [])),
    get: (sql, params) => db.prepare(sql).get(...(params ?? [])),
    close: () => db.close(),
  };
}

function bindParams(sql: string, params: unknown[]): string {
  let i = 0;
  return sql.replace(/\?/g, () => {
    const v = params[i++];
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
    return `'${String(v).replace(/'/g, "''")}'`;
  });
}

function makeRunner(db: Db) {
  return {
    isTransactionActive: false,
    startTransaction: async () => {},
    commitTransaction: async () => {},
    rollbackTransaction: async () => {},
    hasTable: async (t: string) =>
      db.get(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [t]) != null,
    hasColumn: async (t: string, c: string) => {
      if (db.get(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [t]) == null) return false;
      return db.all(`PRAGMA table_info("${t}")`).some((r) => String(r.name) === c);
    },
    query: async (sql: string, params?: unknown[]) => {
      const head = sql.trim().slice(0, 6).toUpperCase();
      if (head.startsWith('SELECT') || head.startsWith('PRAGMA')) return db.all(sql, params);
      db.exec(params && params.length ? bindParams(sql, params) : sql);
      return [];
    },
  };
}

describe('migration 180 : DDL + backfill imputation_order, idempotente', () => {
  let tmpDir: string;
  beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e-school-imp180-')); });
  afterEach(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best-effort */ } });

  async function runTwice(dbPath: string) {
    const db = openDb(dbPath);
    try {
      const m = new ImputationOrder1800000000000();
      await m.up(makeRunner(db) as never);
      await m.up(makeRunner(db) as never);
    } finally {
      db.close();
    }
  }

  it('crée custom_payment_configs + colonnes, backfill le tag, 2e run no-op', async () => {
    const dbPath = path.join(tmpDir, 'legacy.db');
    const db = openDb(dbPath);
    try {
      db.exec(`
        CREATE TABLE "payments" ("id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, "amount" DECIMAL(14,2) NOT NULL, "paymentType" VARCHAR NOT NULL, "paymentMethod" VARCHAR NOT NULL DEFAULT 'cash', "schoolYear" VARCHAR DEFAULT '2025-2026', "comment" VARCHAR NULL);
        INSERT INTO "payments" ("amount","paymentType","paymentMethod","schoolYear","comment") VALUES
          (50000,'tuition','cash','2025-2026','[Réf: X] | [Imputation:LAST_FIRST]'),
          (40000,'tuition','cash','2025-2026','sans tag');
        CREATE TABLE "tranch_config" ("id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, "tranchName" VARCHAR NOT NULL, "amount" DECIMAL(14,2) NOT NULL DEFAULT (0));
        CREATE TABLE "fee_items" ("id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, "name" VARCHAR(150) NOT NULL);
      `);
    } finally {
      db.close();
    }
    await runTwice(dbPath);
    const check = openDb(dbPath);
    try {
      expect(check.get(`SELECT name FROM sqlite_master WHERE type='table' AND name='custom_payment_configs'`)).toBeDefined();
      const payCols = check.all(`PRAGMA table_info("payments")`).map((r) => String(r.name));
      expect(payCols).toContain('imputation_order');
      const rows = check.all(`SELECT "id", "imputation_order" FROM "payments" ORDER BY "id"`);
      expect(String(rows[0].imputation_order)).toBe('LAST_FIRST');
      expect(rows[1].imputation_order).toBeNull();
      const trCols = check.all(`PRAGMA table_info("tranch_config")`).map((r) => String(r.name));
      const feeCols = check.all(`PRAGMA table_info("fee_items")`).map((r) => String(r.name));
      expect(trCols).toContain('position');
      expect(feeCols).toContain('position');
    } finally {
      check.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Volet services (repositories mockés — cf. paymentComptaEdge.spec.ts)
// ---------------------------------------------------------------------------

function mockDsWith(reposByName: Record<string, any>, extra: Record<string, any> = {}) {
  const generic = () => ({
    findOne: vi.fn(async () => null),
    find: vi.fn(async () => []),
    create: vi.fn((x: any) => ({ ...x })),
    save: vi.fn(async (x: any) => ({ ...x, id: x.id ?? 1 })),
    update: vi.fn(async () => ({})),
    remove: vi.fn(async (x: any) => x),
  });
  const mockDS: any = {
    isInitialized: true,
    query: vi.fn(async () => []),
    getRepository: vi.fn((entity: any) => reposByName[entity?.name ?? ''] ?? generic()),
    transaction: vi.fn(async (cb: any) => cb({
      getRepository: vi.fn((entity: any) => reposByName[entity?.name ?? ''] ?? generic()),
    })),
    ...extra,
  };
  vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDS);
  vi.spyOn(AppDataSource, 'initialize').mockResolvedValue(mockDS);
  return mockDS;
}

function customConfigStore() {
  let rows: any[] = [];
  let seq = 1;
  const repo = {
    find: vi.fn(async (opts: any = {}) => {
      let out = [...rows];
      const syFilter = (opts as any)?.where?.schoolYear;
      if (syFilter != null) {
        // Supporte l'opérateur TypeORM In([...]) du scope année-stricte + égalité brute.
        const vals: string[] | null = (() => {
          if (typeof syFilter === 'string') return [syFilter];
          const t = String((syFilter as any)?.type ?? '').toLowerCase();
          const v = (syFilter as any)?.value ?? (syFilter as any)?._value ?? (syFilter as any)?.values;
          if (Array.isArray(v) && (t === 'in' || t === '')) return v.map(String);
          return null;
        })();
        out = vals ? out.filter((r) => vals.includes(String(r.schoolYear ?? ''))) : out.filter((r) => r.schoolYear === syFilter);
      }
      out.sort((a, b) => String(b.schoolYear ?? '').localeCompare(String(a.schoolYear ?? '')) || (a.gradeId - b.gradeId));
      return out;
    }),
    findOne: vi.fn(async ({ where }: any = {}) => {
      if (where?.id != null) return rows.find((r) => r.id === Number(where.id)) ?? null;
      if (where?.gradeId != null) return rows.find((r) => Number(r.gradeId) === Number(where.gradeId) && r.schoolYear === where.schoolYear) ?? null;
      return null;
    }),
    create: vi.fn((x: any) => ({ ...x })),
    save: vi.fn(async (x: any) => {
      if (x.id == null) { const created = { ...x, id: seq++ }; rows.push(created); return created; }
      const i = rows.findIndex((r) => r.id === x.id);
      if (i >= 0) rows[i] = { ...rows[i], ...x };
      else rows.push({ ...x });
      return rows[i >= 0 ? i : rows.length - 1];
    }),
    remove: vi.fn(async (x: any) => { rows = rows.filter((r) => r.id !== x.id); return x; }),
  };
  return { repo, count: () => rows.length };
}

describe('paymentService : custom configs persistées + imputation colonne', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  async function loadService(store: { repo: any }) {
    mockDsWith({ CustomPaymentConfigEntity: store.repo });
    const { PaymentService } = await import('../paymentService');
    return new PaymentService();
  }

  it('upsert par (gradeId, schoolYear) : 2e save écrase en place (id préservé), overwrite no-op, année distincte = 2e ligne', async () => {
    const store = customConfigStore();
    const svc = await loadService(store);
    const base = {
      gradeId: 5, name: 'Config 6ème', paymentType: 'monthly',
      monthlyConfig: { numberOfMonths: 10, paymentImputationOrder: 'LAST_FIRST' },
      totalAnnualAmount: 500000, isDefault: false, schoolYear: '2025-2026',
    };
    const r1 = await svc.saveCustomConfig(base);
    expect(r1.success).toBe(true);
    expect((r1.data as any)?.schoolYear).toBe('2025-2026');
    // 2e sauvegarde même clé SANS overwrite → écrase en place (plus de blocage).
    const rOverwrite = await svc.saveCustomConfig({ ...base, name: 'Config renommée' });
    expect(rOverwrite.success).toBe(true);
    expect((rOverwrite.data as any)?.id).toBe((r1.data as any)?.id);
    expect((rOverwrite.data as any)?.name).toBe('Config renommée');
    expect((rOverwrite.data as any)?.schoolYear).toBe('2025-2026');
    expect(store.count()).toBe(1);
    // overwrite=true → no-op accepté (même résultat : écrasement en place).
    const r2 = await svc.saveCustomConfig({ ...base, name: 'Config renommée', overwrite: true });
    expect(r2.success).toBe(true);
    expect((r2.data as any)?.id).toBe((r1.data as any)?.id);
    expect(store.count()).toBe(1);
    await svc.saveCustomConfig({ ...base, name: 'Config N+1', schoolYear: '2026-2027' });
    expect(store.count()).toBe(2);
    // STRICT par année : sans arg → année courante uniquement (plus de "tout").
    const all = await svc.getCustomConfigs();
    expect(all.success).toBe(true);
    expect((all.data as any).length).toBeGreaterThanOrEqual(1);
    expect((all.data as any).length).toBeLessThanOrEqual(2);
    const y2026 = await svc.getCustomConfigs('2026-2027');
    expect((y2026.data as any)).toHaveLength(1);
    const y2025 = await svc.getCustomConfigs('2025-2026');
    expect((y2025.data as any)).toHaveLength(1);
    const mine = (y2025.data as any).find((c: any) => c.schoolYear === '2025-2026');
    expect(mine?.monthlyConfig?.paymentImputationOrder).toBe('LAST_FIRST');
    expect(mine?.name).toBe('Config renommée');
  });

  it('VALIDATION : gradeId non-entier / schoolYear non-canon rejetés', async () => {
    const store = customConfigStore();
    const svc = await loadService(store);
    const badGrade = await svc.saveCustomConfig({ gradeId: 5.5, name: 'X', schoolYear: '2025-2026' });
    expect(badGrade.success).toBe(false);
    expect(badGrade.error).toBe('VALIDATION');
    const badYear = await svc.saveCustomConfig({ gradeId: 6, name: 'X', schoolYear: '2025' });
    // '2025' civile normalisable → acceptée (canon résolu).
    expect(badYear.success).toBe(true);
    const badYear2 = await svc.saveCustomConfig({ gradeId: 5, name: 'X', schoolYear: 'nawak' });
    expect(badYear2.success).toBe(false);
    expect(badYear2.error).toBe('VALIDATION');
  });

  it('coexistence normal→custom : payment_configs présent ne bloque plus saveCustomConfig (MONTANTS vs ÉCHÉANCIER)', async () => {
    const store = customConfigStore();
    const normalRepo = {
      findOne: vi.fn(async () => ({ id: 9, classId: '5', schoolYear: '2025-2026' })),
      find: vi.fn(async () => []),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => ({ ...x, id: 9 })),
    };
    mockDsWith({ CustomPaymentConfigEntity: store.repo, PaymentConfigEntity: normalRepo });
    const { PaymentService } = await import('../paymentService');
    const svc = new PaymentService();
    // Coexistence autorisée : la normale (MONTANTS) ne bloque pas la custom (ÉCHÉANCIER).
    const first = await svc.saveCustomConfig({ gradeId: 5, name: 'Custom', schoolYear: '2025-2026' });
    expect(first.success).toBe(true);
    // 2e save même clé (même gradeId, même année, sans id/overwrite) → écrase en place.
    const dup = await svc.saveCustomConfig({ gradeId: 5, name: 'Custom bis', schoolYear: '2025-2026' });
    expect(dup.success).toBe(true);
    expect((dup.data as any)?.id).toBe((first.data as any)?.id);
    expect((dup.data as any)?.name).toBe('Custom bis');
    const ok = await svc.saveCustomConfig({ gradeId: 5, name: 'Custom', schoolYear: '2025-2026', overwrite: true });
    expect(ok.success).toBe(true);
  });

  it('contrainte UNIQUE catchée → rejouée en upsert, jamais ALREADY_CONFIGURED', async () => {
    const repo = {
      find: vi.fn(async () => []),
      findOne: vi.fn(async () => null),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async () => { throw new Error('UNIQUE constraint failed: custom_payment_configs.gradeId, schoolYear'); }),
    };
    mockDsWith({ CustomPaymentConfigEntity: repo });
    const { PaymentService } = await import('../paymentService');
    const svc = new PaymentService();
    const r = await svc.saveCustomConfig({ gradeId: 7, name: 'C', schoolYear: '2025-2026' });
    expect(r.success).toBe(false);
    // SAVE ÉCRASE TOUJOURS : le code ne retourne plus jamais ALREADY_CONFIGURED
    // (course UQ sans ligne gagnante relisible → erreur générique, pas de blocage).
    expect(r.error).not.toBe('ALREADY_CONFIGURED');
  });

  it('saveCustomConfig distingue créée vs mise à jour (toast/audit/support)', async () => {
    const store = customConfigStore();
    const svc = await loadService(store);
    const created = await svc.saveCustomConfig({ gradeId: 11, name: 'Custom new', schoolYear: '2025-2026' });
    expect(created.success).toBe(true);
    expect(String((created as any)?.message ?? '')).toMatch(/créée/i);
    const updated = await svc.saveCustomConfig({ gradeId: 11, name: 'Custom new bis', schoolYear: '2025-2026' });
    expect(updated.success).toBe(true);
    expect((updated.data as any)?.id).toBe((created.data as any)?.id);
    expect(String((updated as any)?.message ?? '')).toMatch(/mise à jour/i);
  });

  it('saveCustomConfig UQ implicite : sans schoolYear → re-résout année courante et écrase gagnant', async () => {
    const { canonicalForDate } = await import('../../lib/schoolYear');
    const canon = canonicalForDate(new Date());
    let saveCalls = 0;
    const winner = { id: 55, gradeId: 7, name: 'C old', paymentType: 'monthly', schoolYear: canon, monthlyConfig: null, installmentConfig: null, customSchedule: null, totalAnnualAmount: 1, isDefault: false };
    const repo: any = {
      find: vi.fn(async () => []),
      findOne: vi.fn(async ({ where }: any = {}) => {
        // Try principal : course simulée (rien vu) ; catch : gagnant relisible.
        if (saveCalls === 0) return null;
        if (Number((where as any)?.gradeId) === 7 && String((where as any)?.schoolYear) === canon) return { ...winner };
        return null;
      }),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => {
        saveCalls++;
        if (saveCalls === 1) throw new Error('UNIQUE constraint failed: custom_payment_configs.gradeId, schoolYear');
        return { ...x, id: 55 };
      }),
    };
    mockDsWith({ CustomPaymentConfigEntity: repo });
    const { PaymentService } = await import('../paymentService');
    const svc = new PaymentService();
    // Payload SANS schoolYear (implicite) → le catch doit re-résoudre l'année
    // courante au lieu du CONFLICT générique, comme le try principal.
    const r = await svc.saveCustomConfig({ gradeId: 7, name: 'C retry' });
    expect(r.success).toBe(true);
    expect((r.data as any)?.id).toBe(55);
    expect((r.data as any)?.schoolYear).toBe(canon);
    expect(String((r as any)?.message ?? '')).toMatch(/mise à jour/i);
  });

  it('canal IPC : requireYearWrite sur saveCustomConfig/deleteCustomConfig + schoolYear propagé en lecture', async () => {
    const eventsPath = path.resolve(__dirname, '../../../events.ts');
    const src = fs.readFileSync(eventsPath, 'utf8');
    for (const ch of ['payment:saveCustomConfig', 'payment:deleteCustomConfig', 'payment:saveConfig']) {
      const idx = src.indexOf(`protectedHandle("${ch}"`);
      expect(idx).toBeGreaterThan(-1);
      const block = src.slice(idx, idx + 800);
      expect(block).toContain('requireYearWrite');
    }
    expect(src).toContain('payment:getCustomConfigs');
    expect(src).toContain('payment:getConfigs');
  });

  it('addPayment écrit la colonne imputation_order + conserve le tag compat', async () => {
    const store = customConfigStore();
    let created: any = null;
    const paymentRepo = {
      findOne: vi.fn(async () => null),
      find: vi.fn(async () => []),
      create: vi.fn((x: any) => { created = { ...x }; return { ...x }; }),
      save: vi.fn(async (x: any) => ({ ...x, id: 7 })),
    };
    const student = { id: 1, matricule: 'EL-001', grade: { id: 5 } };
    mockDsWith({
      CustomPaymentConfigEntity: store.repo,
      PaymentEntity: paymentRepo,
      StudentEntity: { findOne: vi.fn(async () => student) },
      ReceiptCounterEntity: {
        findOne: vi.fn(async () => null),
        create: vi.fn((x: any) => ({ ...x })),
        save: vi.fn(async (x: any) => ({ ...x, lastNumber: 1 })),
      },
    });
    const { PaymentService } = await import('../paymentService');
    const svc = new PaymentService();
    const r = await svc.addPayment({
      studentId: 1, amount: 50000, paymentType: 'tuition', paymentMethod: 'cash',
      schoolYear: '2025-2026', imputationOrder: 'LAST_FIRST',
    } as any);
    expect(r.success).toBe(true);
    expect(created?.imputationOrder).toBe('LAST_FIRST');
    expect(String(created?.comment ?? '')).toContain('[Imputation:LAST_FIRST]');
  });

  it('getPaymentsByStudent : orderBy created_at ASC, id ASC + imputationOrder par paiement', async () => {
    const store = customConfigStore();
    const payRows = [
      { id: 3, amount: 10, paymentType: 'tuition', schoolYear: '2025-2026', created_at: new Date('2025-11-01'), comment: 'x | [Imputation:LAST_FIRST]' },
      { id: 1, amount: 20, paymentType: 'tuition', schoolYear: '2025-2026', created_at: new Date('2025-10-01'), imputationOrder: 'FIRST_FIRST', comment: '' },
    ];
    const payRepo = { find: vi.fn(async () => payRows) };
    const student = { id: 1, matricule: 'EL-001', grade: { id: 5 }, isNew: true };
    mockDsWith({
      CustomPaymentConfigEntity: store.repo,
      StudentEntity: { findOne: vi.fn(async () => student) },
      PaymentConfigEntity: { findOne: vi.fn(async () => null) },
      PaymentEntity: payRepo,
      ScholarshipEntity: { findOne: vi.fn(async () => null) },
    });
    const { PaymentService } = await import('../paymentService');
    const svc = new PaymentService();
    const r = await svc.getPaymentsByStudent(1, '2025-2026');
    expect(r.success).toBe(true);
    expect(payRepo.find).toHaveBeenCalledWith(expect.objectContaining({ order: { created_at: 'ASC', id: 'ASC' } }));
    const pays = (r.data as any)?.payments ?? [];
    expect(pays).toHaveLength(2);
    expect(pays.find((p: any) => p.id === 3)?.imputationOrder).toBe('LAST_FIRST');
    expect(pays.find((p: any) => p.id === 1)?.imputationOrder).toBe('FIRST_FIRST');
  });
});

describe('accountingService.receiptGet : colonne d\'abord, gradeId + tranches/feeItems ordonnés', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  async function receiptWith(payment: any) {
    mockDsWith({
      PaymentEntity: { findOne: vi.fn(async () => payment) },
      SchoolEntity: { findOne: vi.fn(async () => null) },
      PaymentAnnualConfigEntity: {
        find: vi.fn(async () => [{
          id: 1, schoolYear: '2025-2026', grade: { id: 9 },
          tranches: [
            { id: 30, tranchName: 'T2', amount: 1, position: 1 },
            { id: 10, tranchName: 'T1', amount: 2, position: 0 },
          ],
        }]),
      },
      FeeItemEntity: {
        find: vi.fn(async () => [
          { id: 5, name: 'F2', amount: 1, position: 1, schoolYear: '2025-2026' },
          { id: 2, name: 'F1', amount: 2, position: 0, schoolYear: '2025-2026' },
        ]),
      },
    });
    const { accountingService } = await import('../accountingService');
    return accountingService.receiptGet(5);
  }

  const basePayment = {
    id: 5, receiptNumber: 'R-2025-0001', amount: 50000, paymentMethod: 'cash',
    paymentType: 'tuition', currency: 'GNF', created_at: new Date('2025-10-05'),
    schoolYear: '2025-2026',
    student: { firstname: 'A', lastname: 'B', matricule: 'EL-1', grade: { id: 9, name: '6ème' } },
  };

  it('colonne imputation_order prioritaire sur l\'absence de tag + ordre position', async () => {
    const r = await receiptWith({ ...basePayment, imputationOrder: 'LAST2_THEN_FIRST', comment: 'sans tag' });
    expect(r.success).toBe(true);
    expect((r.data as any)?.imputationOrder).toBe('LAST2_THEN_FIRST');
    expect((r.data as any)?.paymentImputationOrder).toBe('LAST2_THEN_FIRST');
    expect((r.data as any)?.gradeId).toBe(9);
    expect(((r.data as any)?.tranches ?? []).map((t: any) => t.name)).toEqual(['T1', 'T2']);
    expect(((r.data as any)?.feeItems ?? []).map((f: any) => f.name)).toEqual(['F1', 'F2']);
  });

  it('repli tag legacy quand la colonne est NULL', async () => {
    const r = await receiptWith({ ...basePayment, imputationOrder: null, comment: 'x | [Imputation:LAST_FIRST]' });
    expect(r.success).toBe(true);
    expect((r.data as any)?.imputationOrder).toBe('LAST_FIRST');
  });
});
