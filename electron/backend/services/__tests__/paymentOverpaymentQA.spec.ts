import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-overpay-qa') },
}));

import { AppDataSource } from '../../../data-source';

/**
 * QA cas limites paiements — garde anti-dépassement OVERPAYMENT.
 * - inscription 100000 vs tentative 2000000 → OVERPAYMENT
 * - cumul partiels : 40000+40000 sur dû 100000 → reste 20000 ;
 *   tentative 30000 → OVERPAYMENT, tentative 20000 → success
 * - bourse 50% sur tuition 500000 → dû ajusté 250000 ;
 *   tentative 300000 → OVERPAYMENT, tentative 200000 → success
 * Ne touche à aucun source : mocks AppDataSource uniquement.
 */
describe('Paiements — garde OVERPAYMENT (cas limites QA)', () => {
  const SY = '2025-2026';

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

  function mockOverpayDs(opts: {
    config?: any;
    payments?: any[];
    scholarship?: any | null;
    student?: any;
  } = {}) {
    const config = opts.config ?? { inscriptionFee: 100000, reInscriptionFee: 100000, annualAmount: 0 };
    const payments = opts.payments ?? [];
    const scholarship = opts.scholarship ?? null;
    const student = opts.student ?? { id: 1, matricule: 'EL-001', isNew: true, grade: { id: 5 } };

    const studentRepo: any = {
      findOne: vi.fn(async () => ({ ...student })),
    };
    const cfgRepo: any = {
      findOne: vi.fn(async () => ({ ...config })),
      find: vi.fn(async () => [{ ...config }]),
    };
    const payRepo: any = {
      findOne: vi.fn(async () => null),
      find: vi.fn(async () => [...payments]),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => ({ ...x, id: x.id ?? 99 })),
    };
    const schRepo: any = {
      findOne: vi.fn(async () => (scholarship ? { ...scholarship } : null)),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => ({ ...x, id: x.id ?? 7 })),
      update: vi.fn(async () => ({ affected: 1 })),
    };
    const movRepo: any = {
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => ({ ...x, id: x.id ?? 55 })),
      findOne: vi.fn(async () => null),
    };
    const counterRepo: any = {
      findOne: vi.fn(async () => null),
      create: vi.fn((x: any) => ({ ...x })),
      save: vi.fn(async (x: any) => ({ ...x })),
    };
    const schoolRepo: any = { findOne: vi.fn(async () => ({ country: 'Guinée' })) };
    const yearRepo: any = { findOne: vi.fn(async () => null), find: vi.fn(async () => []) };

    const byName = (entity: any) => {
      const n = entity?.name ?? '';
      if (n.includes('Student')) return studentRepo;
      if (n.includes('PaymentConfig')) return cfgRepo;
      if (n === 'PaymentEntity' || n.includes('Payment') && !n.includes('Config') && !n.includes('Professor')) return payRepo;
      if (n.includes('Scholarship')) return schRepo;
      if (n.includes('CashMovement')) return movRepo;
      if (n.includes('ReceiptCounter') || n.includes('Counter')) return counterRepo;
      if (n.includes('School') && !n.includes('Year')) return schoolRepo;
      if (n.includes('YearRepartition')) return yearRepo;
      return {
        findOne: vi.fn(async () => null),
        find: vi.fn(async () => []),
        create: vi.fn((x: any) => ({ ...x })),
        save: vi.fn(async (x: any) => ({ ...x, id: x?.id ?? 1 })),
        update: vi.fn(async () => ({ affected: 0 })),
      } as any;
    };

    const mockDS: any = {
      isInitialized: true,
      query: vi.fn(async () => []),
      getRepository: vi.fn((e: any) => byName(e)),
      transaction: vi.fn(async (cb: any) =>
        cb({ getRepository: vi.fn((e: any) => byName(e)), query: vi.fn(async () => []) }),
      ),
    };
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDS);
    vi.spyOn(AppDataSource, 'initialize').mockResolvedValue(mockDS);
    return { mockDS, payRepo };
  }

  it('inscription 100000 vs tentative 2000000 → OVERPAYMENT', async () => {
    mockOverpayDs({
      config: { inscriptionFee: 100000, reInscriptionFee: 100000, annualAmount: 0 },
      payments: [],
    });
    const svc = await loadService();
    const r = await svc.addPayment({
      studentId: 1, amount: 2000000, paymentType: 'inscription',
      paymentMethod: 'cash', schoolYear: SY,
    } as any);
    expect(r.success).toBe(false);
    expect(r.error).toBe('OVERPAYMENT');
    expect(String(r.message)).toMatch(/reste 100000/i);
  });

  it('cumul partiels 40000+40000 → reste 20000 : 30000 refusé, 20000 accepté', async () => {
    const prior = [
      { id: 1, amount: 40000, paymentType: 'inscription', schoolYear: SY, deleted_at: null },
      { id: 2, amount: 40000, paymentType: 'inscription', schoolYear: SY, deleted_at: null },
    ];
    mockOverpayDs({
      config: { inscriptionFee: 100000, reInscriptionFee: 100000, annualAmount: 0 },
      payments: prior,
    });
    const svc = await loadService();
    const refused = await svc.addPayment({
      studentId: 1, amount: 30000, paymentType: 'inscription',
      paymentMethod: 'cash', schoolYear: SY,
    } as any);
    expect(refused.success).toBe(false);
    expect(refused.error).toBe('OVERPAYMENT');
    expect(String(refused.message)).toMatch(/reste 20000/i);

    const ok = await svc.addPayment({
      studentId: 1, amount: 20000, paymentType: 'inscription',
      paymentMethod: 'cash', schoolYear: SY,
    } as any);
    expect(ok.success).toBe(true);
  });

  it('bourse 50% sur tuition 500000 → dû 250000 : 300000 refusé, 200000 accepté', async () => {
    mockOverpayDs({
      config: { inscriptionFee: 0, reInscriptionFee: 0, annualAmount: 500000 },
      payments: [],
      scholarship: { id: 9, studentId: 1, percentage: 50, isActive: true, schoolYear: SY },
    });
    const svc = await loadService();
    const refused = await svc.addPayment({
      studentId: 1, amount: 300000, paymentType: 'tuition',
      paymentMethod: 'cash', schoolYear: SY,
    } as any);
    expect(refused.success).toBe(false);
    expect(refused.error).toBe('OVERPAYMENT');

    const ok = await svc.addPayment({
      studentId: 1, amount: 200000, paymentType: 'tuition',
      paymentMethod: 'cash', schoolYear: SY,
    } as any);
    expect(ok.success).toBe(true);
  });
});
