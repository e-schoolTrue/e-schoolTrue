import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: vi.fn(() => "/tmp/e-school-test-fee-batch") },
}));

import { PaymentService } from "../paymentService";
import { AppDataSource } from "../../../data-source";
import { StudentEntity } from "../../entities/students";
import { PaymentConfigEntity } from "../../entities/paymentConfig";
import { PaymentEntity } from "../../entities/payment";
import { ScholarshipEntity } from "../../entities/scholarship";
import { classifyFeeStatus } from "../../lib/feeStatus";

describe("classifyFeeStatus (parité ancien calcul N+1)", () => {
  it("aucun paiement cible, aucun paiement du tout → unknown", () => {
    expect(classifyFeeStatus([], [], 100, 0)).toEqual({ feeStatus: "unknown", paidTargetYear: false });
  });

  it("aucun paiement cible mais paiements scope → unpaid", () => {
    expect(classifyFeeStatus([{ amount: 50 }], [], 100, 50)).toEqual({ feeStatus: "unpaid", paidTargetYear: false });
  });

  it("paiement cible à 0 → unpaid mais paidTargetYear", () => {
    expect(classifyFeeStatus([{ amount: 0 }], [{ amount: 0 }], 100, 0)).toEqual({ feeStatus: "unpaid", paidTargetYear: true });
  });

  it("soldé quand seuls des paiements cible et totalPaid >= totalDue", () => {
    expect(classifyFeeStatus([{ amount: 100 }], [{ amount: 100 }], 100, 100)).toEqual({ feeStatus: "paid", paidTargetYear: true });
  });

  it("partiel si reste dû", () => {
    expect(classifyFeeStatus([{ amount: 40 }], [{ amount: 40 }], 100, 40)).toEqual({ feeStatus: "partial", paidTargetYear: true });
  });

  it("partiel si des paiements hors cible sont mêlés (jamais soldé sur totaux globaux)", () => {
    expect(classifyFeeStatus([{ amount: 100 }, { amount: 10 }], [{ amount: 100 }], 100, 110)).toEqual({ feeStatus: "partial", paidTargetYear: true });
  });

  it("partiel si totalDue = 0 (config absente)", () => {
    expect(classifyFeeStatus([{ amount: 10 }], [{ amount: 10 }], 0, 10)).toEqual({ feeStatus: "partial", paidTargetYear: true });
  });
});

describe("PaymentService.getFeeStatusesBatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeDs(seed: {
    students: any[];
    configs: any[];
    payments: any[];
    scholarships?: any[];
  }) {
    const calls = { students: 0, configs: 0, payments: 0, scholarships: 0 };
    const matchIn = (cell: any, v: any): boolean => {
      if (v && typeof v === "object") {
        const vals = (v as any).value ?? (v as any)._value;
        if (Array.isArray(vals)) return vals.map(String).includes(String(cell ?? ""));
      }
      return String(cell ?? "") === String(v ?? "");
    };
    const rowsMatching = (rows: any[], where: any) =>
      rows.filter((r) => Object.entries(where || {}).every(([k, v]) => matchIn(r[k], v)));
    const repoFor = (entity: any) => {
      if (entity === StudentEntity) {
        return {
          find: async ({ where }: any) => { calls.students++; return rowsMatching(seed.students, where); },
        };
      }
      if (entity === PaymentConfigEntity) {
        return {
          find: async ({ where }: any) => { calls.configs++; return rowsMatching(seed.configs, where); },
        };
      }
      if (entity === ScholarshipEntity) {
        return {
          find: async ({ where }: any) => { calls.scholarships++; return rowsMatching(seed.scholarships ?? [], where); },
        };
      }
      if (entity === PaymentEntity) {
        return {
          find: async ({ where }: any) => {
            calls.payments++;
            const ids = (where as any)?.student?.id?.value ?? (where as any)?.student?.id?._value ?? [];
            return seed.payments.filter((p) => (ids as any[]).map(String).includes(String(p.studentId)));
          },
        };
      }
      return { find: async () => [], findOne: async () => null };
    };
    return {
      calls,
      ds: {
        isInitialized: true,
        manager: { getRepository: repoFor },
        getRepository: repoFor,
      },
    };
  }

  it("calcule paid/partial/unpaid/unknown en un seul lot et n appelle chaque repo qu une fois", async () => {
    const { ds, calls } = makeDs({
      students: [
        { id: 1, isNew: false, grade: { id: 10 } },
        { id: 2, isNew: true, grade: { id: 10 } },
        { id: 3, isNew: true, grade: { id: 10 } },
        { id: 4, isNew: true, grade: { id: 10 } },
      ],
      configs: [
        { classId: "10", schoolYear: "2026-2027", annualAmount: 100, inscriptionFee: 10, reInscriptionFee: 5 },
      ],
      payments: [
        { studentId: 1, schoolYear: "2026-2027", amount: 105 },
        { studentId: 2, schoolYear: "2026-2027", amount: 30 },
        { studentId: 3, schoolYear: "2025-2026", amount: 40 },
      ],
    });
    vi.spyOn(AppDataSource, "getInstance").mockReturnValue(ds as any);
    const svc = new PaymentService();
    const res: any = await svc.getFeeStatusesBatch([1, 2, 3, 4, 999], "2026-2027");
    expect(res.success).toBe(true);
    expect(res.data.statuses[1]).toEqual({ feeStatus: "paid", paidTargetYear: true });
    expect(res.data.statuses[2]).toEqual({ feeStatus: "partial", paidTargetYear: true });
    expect(res.data.statuses[3]).toEqual({ feeStatus: "unknown", paidTargetYear: false });
    expect(res.data.statuses[4]).toEqual({ feeStatus: "unknown", paidTargetYear: false });
    expect(res.data.statuses[999]).toEqual({ feeStatus: "unknown", paidTargetYear: false });
    // Un seul appel par repository (batch, pas de N+1).
    expect(calls.students).toBe(1);
    expect(calls.configs).toBe(1);
    expect(calls.payments).toBe(1);
    expect(calls.scholarships).toBe(1);
  });

  it("prend en compte la bourse active de l année cible (due ajusté)", async () => {
    const { ds } = makeDs({
      students: [{ id: 1, isNew: true, grade: { id: 10 } }],
      configs: [{ classId: "10", schoolYear: "2026-2027", annualAmount: 100, inscriptionFee: 0, reInscriptionFee: 0 }],
      scholarships: [
        { studentId: 1, isActive: true, schoolYear: "2025-2026", percentage: 10 },
        { studentId: 1, isActive: true, schoolYear: "2026-2027", percentage: 50 },
      ],
      payments: [{ studentId: 1, schoolYear: "2026-2027", amount: 50 }],
    });
    vi.spyOn(AppDataSource, "getInstance").mockReturnValue(ds as any);
    const svc = new PaymentService();
    const res: any = await svc.getFeeStatusesBatch([1], "2026-2027");
    // due = 100 - 50% = 50, payé 50 → soldé.
    expect(res.data.statuses[1]).toEqual({ feeStatus: "paid", paidTargetYear: true });
  });
});
