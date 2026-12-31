/**
 * Classification pure du statut de frais d'un élève pour l'écran Réinscription.
 * Extrait de l'ancien calcul N+1 (ReEnrollmentView) pour garantir la parité
 * et permettre le calcul groupé backend sans audit par élève.
 */
export type FeeStatus = "paid" | "partial" | "unpaid" | "unknown";

export interface FeePaymentLike {
    schoolYear?: string | null;
    amount?: number | string | null;
    deleted_at?: unknown;
}

export interface FeeStatusResult {
    feeStatus: FeeStatus;
    paidTargetYear: boolean;
}

export function classifyFeeStatus(
    pays: FeePaymentLike[],
    targetPays: FeePaymentLike[],
    totalDue: number,
    totalPaid: number
): FeeStatusResult {
    if (targetPays.length === 0) {
        return { feeStatus: pays.length > 0 ? "unpaid" : "unknown", paidTargetYear: false };
    }
    const targetPaid = targetPays.reduce((a, p) => a + Number(p.amount ?? 0), 0);
    if (targetPaid <= 0) {
        return { feeStatus: "unpaid", paidTargetYear: true };
    }
    const due = Number(totalDue ?? 0);
    const paid = Number(totalPaid ?? 0);
    // Si les totaux portent sur la seule année cible, on peut conclure "soldé".
    const scoped = pays.length === targetPays.length && due > 0;
    const remaining = scoped ? Math.max(0, due - paid) : NaN;
    return { feeStatus: scoped && remaining <= 0 ? "paid" : "partial", paidTargetYear: true };
}
