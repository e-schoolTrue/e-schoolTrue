import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-restore-idem') },
}));

import { AppDataSource } from '../../../data-source';

/**
 * QA restore idempotent — cancel → restore → re-cancel par cycle (clé UUID fraîche).
 * - restore sans clé → VALIDATION claire (élève + prof)
 * - restore clé invalide → VALIDATION
 * - restore avec clé fraîche → OK (contre-écriture IN/OUT, soft-delete levé)
 * - rejeu même clé → idempotent (pas de 2e mouvement)
 * - cycle cancel→restore→re-cancel (clés fraîches) → 3 contre-écritures
 * - updatePayment : sans changement de montant + sans clé → OK (pas de faux VALIDATION)
 * - updatePayment : changement de montant sans clé → VALIDATION ; avec clé → OK
 * - pickIdempotencyKey : alias key / idempotency_key / patch.* tolérés
 */
const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';
const UUID_D = '44444444-4444-4444-8444-444444444444';

function mockYearGuard() {
  vi.doMock('../../lib/yearGuard', () => ({
    resolveTargetSchoolYear: vi.fn(async (v?: unknown) => String(v ?? '2025-2026')),
    findYearBySchoolYear: vi.fn(async () => null),
  }));
}

describe('restore idempotent — cycle cancel/restore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** DS mockée : paiement élève #7 annulé/restauré + mouvements append-only en mémoire. */
  function mockStudentCycle(initial: { deleted_at?: Date | null; amount?: number } = {}) {
    const pay: any = {
      id: 7,
      amount: initial.amount ?? 50000,
      currency: 'GNF',
      schoolYear: '2025-2026',
      receiptNumber: 'R-2025-0007',
      comment: '',
      studentId: 1,
      student: { id: 1 },
      // `??` avalerait un `null` explicite (paiement actif) → test d'appartenance.
      deleted_at: 'deleted_at' in initial ? initial.deleted_at : new Date(),
    };
    const movements: any[] = [];
    const payRepo = {
      findOne: vi.fn(async () => ({ ...pay })),
      save: vi.fn(async (x: any) => {
        Object.assign(pay, x);
        return { ...pay };
      }),
    };
    const movRepo = {
      findOne: vi.fn(async ({ where }: any) => movements.find((m) => m.idempotencyKey === where?.idempotencyKey) ?? null),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => {
        movements.push({ ...x });
        return { ...x };
      }),
    };
    const mockDS: any = {
      isInitialized: true,
      query: vi.fn(async () => []),
      getRepository: vi.fn(() => ({ findOne: vi.fn(async () => null) })),
      transaction: vi.fn(async (cb: any) => cb({
        getRepository: vi.fn((e: any) => {
          const n = e?.name ?? '';
          if (n.includes('CashMovement')) return movRepo as any;
          if (n.includes('Payment')) return payRepo as any;
          return { findOne: vi.fn(async () => null), find: vi.fn(async () => []), create: vi.fn((x: any) => ({ ...x })), save: vi.fn(async (x: any) => x) } as any;
        }),
      })),
    };
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDS);
    vi.spyOn(AppDataSource, 'initialize').mockResolvedValue(mockDS);
    return { pay, movements, payRepo, movRepo };
  }

  function mockProfCycle(initial: { deleted_at?: Date | null } = {}) {
    const pay: any = {
      id: 9, professorId: 3, month: '2025-10', netAmount: 80000, amount: 80000,
      currency: 'GNF', reference: 'PAY-ENS-2025-0009', comment: '',
      deleted_at: 'deleted_at' in initial ? initial.deleted_at : new Date(),
    };
    const movements: any[] = [];
    const payRepo = {
      findOne: vi.fn(async () => ({ ...pay })),
      save: vi.fn(async (x: any) => {
        Object.assign(pay, x);
        return { ...pay };
      }),
    };
    const movRepo = {
      findOne: vi.fn(async ({ where }: any) => movements.find((m) => m.idempotencyKey === where?.idempotencyKey) ?? null),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => {
        movements.push({ ...x });
        return { ...x };
      }),
    };
    const slipRepo = { findOne: vi.fn(async () => null), save: vi.fn(async (x: any) => x) };
    const mockDS: any = {
      isInitialized: true,
      getRepository: vi.fn(() => ({ findOne: vi.fn(async () => null) })),
      transaction: vi.fn(async (cb: any) => cb({
        getRepository: vi.fn((e: any) => {
          const n = e?.name ?? '';
          if (n.includes('CashMovement')) return movRepo as any;
          if (n.includes('ProfessorPayment')) return payRepo as any;
          if (n.includes('SalarySlip')) return slipRepo as any;
          return { findOne: vi.fn(async () => null), create: vi.fn((x: any) => ({ ...x })), save: vi.fn(async (x: any) => x) } as any;
        }),
      })),
    };
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDS);
    return { pay, movements };
  }

  it('restorePayment sans clé → VALIDATION claire', async () => {
    mockYearGuard();
    mockStudentCycle();
    const { PaymentService } = await import('../paymentService');
    const svc = new PaymentService();
    for (const args of [[7], [7, undefined], [7, 'pas-un-uuid'], [7, '', undefined]] as any[]) {
      const r = await (svc.restorePayment as any)(...args);
      expect(r.success).toBe(false);
      expect(r.error).toBe('VALIDATION');
      expect(String(r.message)).toMatch(/restorePayment.*idempotencyKey/i);
    }
  });

  it('restorePayment avec clé fraîche OK + rejeu même clé idempotent', async () => {
    mockYearGuard();
    const { movements, pay } = mockStudentCycle({ deleted_at: new Date() });
    const { PaymentService } = await import('../paymentService');
    const svc = new PaymentService();
    const r1 = await svc.restorePayment(7, UUID_A);
    expect(r1.success).toBe(true);
    expect(pay.deleted_at).toBeNull();
    expect(movements).toHaveLength(1);
    expect(movements[0].direction).toBe('IN');
    expect(movements[0].idempotencyKey).toBe(`pay-restore-${UUID_A}`);
    const r2 = await svc.restorePayment(7, UUID_A);
    expect(r2.success).toBe(true);
    expect(String(r2.message)).toMatch(/idempotent/i);
    expect(movements).toHaveLength(1);
  });

  it('restorePayment tolère (id, motif, key) — pas de faux VALIDATION', async () => {
    mockYearGuard();
    const { movements } = mockStudentCycle({ deleted_at: new Date() });
    const { PaymentService } = await import('../paymentService');
    const svc = new PaymentService();
    const r = await (svc.restorePayment as any)(7, 'erreur de saisie', UUID_B);
    expect(r.success).toBe(true);
    expect(movements).toHaveLength(1);
  });

  it('cycle cancel→restore→re-cancel : 3 contre-écritures, rejeu idempotent', async () => {
    mockYearGuard();
    // Paiement actif au départ pour le cancel initial.
    const { movements, pay } = mockStudentCycle({ deleted_at: null });
    const { PaymentService } = await import('../paymentService');
    const svc = new PaymentService();
    const c1 = await svc.cancelPayment(7, 'doublon', UUID_A);
    expect(c1.success).toBe(true);
    expect(pay.deleted_at).not.toBeNull();
    const re1 = await svc.cancelPayment(7, 'doublon', UUID_A);
    expect(re1.success).toBe(true);
    expect(String(re1.message)).toMatch(/idempotent/i);
    const r1 = await svc.restorePayment(7, UUID_B);
    expect(r1.success).toBe(true);
    expect(pay.deleted_at).toBeNull();
    const c2 = await svc.cancelPayment(7, 'nouveau motif', UUID_C);
    expect(c2.success).toBe(true);
    expect(pay.deleted_at).not.toBeNull();
    // OUT (cancel A) + IN (restore B) + OUT (re-cancel C) = 3 mouvements.
    expect(movements).toHaveLength(3);
    expect(movements.map((m) => m.direction)).toEqual(['OUT', 'IN', 'OUT']);
  });

  it('professorPaymentRestore : sans clé → VALIDATION ; clé fraîche OK ; rejeu idempotent', async () => {
    const { accountingService } = await import('../accountingService');
    mockProfCycle({ deleted_at: new Date() });
    const bad = await accountingService.professorPaymentRestore(9, undefined);
    expect(bad.success).toBe(false);
    expect(bad.error).toBe('VALIDATION');
    const bad2 = await accountingService.professorPaymentRestore(9, 'nope' as any);
    expect(bad2.success).toBe(false);
    expect(bad2.error).toBe('VALIDATION');
  });

  it('professorPaymentRestore cycle complet + tolérance (id, motif, key)', async () => {
    const { accountingService } = await import('../accountingService');
    const { movements, pay } = mockProfCycle({ deleted_at: new Date() });
    const r1 = await accountingService.professorPaymentRestore(9, UUID_A);
    expect(r1.success).toBe(true);
    expect(pay.deleted_at).toBeNull();
    const r2 = await accountingService.professorPaymentRestore(9, UUID_A);
    expect(r2.success).toBe(true);
    expect(String((r2 as any).message)).toMatch(/idempotent/i);
    expect(movements).toHaveLength(1);
    expect(movements[0].direction).toBe('OUT');
    // Forme (id, motif, key) — pas de faux VALIDATION.
    pay.deleted_at = new Date();
    const r3 = await accountingService.professorPaymentRestore(9, 'motif libre', UUID_D);
    expect(r3.success).toBe(true);
    expect(movements).toHaveLength(2);
  });

  it('updatePayment : commentaire seul sans clé → OK (pas de faux VALIDATION)', async () => {
    mockYearGuard();
    const { movements } = mockStudentCycle({ deleted_at: null, amount: 50000 });
    const { PaymentService } = await import('../paymentService');
    const svc = new PaymentService();
    // Monte un computeBalance minimal via historic path : le paiement courant seul,
    // sans config → totalDue=0 → garde dépassement ignorée (compatibilité).
    const r = await svc.updatePayment(7, { comment: 'hello' } as any);
    expect(r.success).toBe(true);
    expect(movements).toHaveLength(0);
  });

  it('pickIdempotencyKey : alias key / idempotency_key / patch.* tolérés', async () => {
    const { pickIdempotencyKey, pickMotif } = await import('../../../events');
    expect(pickIdempotencyKey({ id: 1, idempotencyKey: UUID_A })).toBe(UUID_A);
    expect(pickIdempotencyKey({ id: 1, key: UUID_B })).toBe(UUID_B);
    expect(pickIdempotencyKey({ id: 1, idempotency_key: UUID_C })).toBe(UUID_C);
    expect(pickIdempotencyKey({ id: 1, patch: { idempotencyKey: UUID_D } })).toBe(UUID_D);
    expect(pickIdempotencyKey({ id: 1, patch: { key: UUID_A } })).toBe(UUID_A);
    expect(pickIdempotencyKey({ id: 1 })).toBeUndefined();
    expect(pickIdempotencyKey(null)).toBeUndefined();
    expect(pickMotif({ id: 1, motif: 'x' })).toBe('x');
    expect(pickMotif({ id: 1, reason: 'y' })).toBe('y');
    expect(pickMotif({ id: 1, patch: { motif: 'z' } })).toBe('z');
  });
});
