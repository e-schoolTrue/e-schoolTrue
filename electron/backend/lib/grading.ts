/**
 * Barème et seuils de décision partagés backend (miroir de src/utils/grade.ts).
 * Primaire/Préscolaire : notes sur 10 + appréciations guinéennes.
 * Secondaire : base 20 (ou base configurée), seuils proportionnels.
 */
export type SchoolLevelLike = "PRESCOLAIRE" | "PRIMAIRE" | "SECONDAIRE" | null | undefined;

export function normalizeLevel(level?: unknown): "PRESCOLAIRE" | "PRIMAIRE" | "SECONDAIRE" | null {
    if (level == null) return null;
    const v = String(level).trim().toUpperCase();
    if (!v) return null;
    if (v === "PRESCHOOL" || v === "PRESCOLAIRE" || v === "MATERNELLE") return "PRESCOLAIRE";
    if (v === "PRIMARY" || v === "PRIMAIRE" || v === "ELEMENTAIRE") return "PRIMAIRE";
    if (v === "SECONDARY" || v === "SECONDAIRE" || v === "COLLEGE" || v === "LYCEE") return "SECONDAIRE";
    return null;
}

export function isPrimaryLevel(level?: unknown): boolean {
    const lv = normalizeLevel(level);
    return lv === "PRIMAIRE" || lv === "PRESCOLAIRE";
}

/** Base de notation : /10 au primaire/préscolaire, base configurée (défaut 20) au secondaire. */
export function baseForLevel(level?: unknown, configuredBase?: number | null): number {
    if (isPrimaryLevel(level)) return 10;
    const b = Number(configuredBase);
    return Number.isFinite(b) && b > 0 ? b : 20;
}

export function getAppreciation(note: number, base = 20, level?: unknown): string {
    if (!Number.isFinite(Number(note)) || !Number.isFinite(Number(base)) || Number(base) <= 0) return "Travail Faible, Des Efforts à Faire !";
    const n = Number(note);
    const b = Number(base);
    const primary = isPrimaryLevel(level);
    if (n >= 0.9 * b) return "Excellent";
    if (n >= 0.8 * b) return "Très Bien";
    if (n >= 0.7 * b) return "Bien";
    if (n >= 0.6 * b) return "Assez Bien";
    if (n >= 0.5 * b) return "Passable";
    if (n >= 0.4 * b) return "Insuffisant";
    return primary ? "Travail Faible, Des Efforts à Faire !" : "Très Insuffisant";
}

export interface AnnualEvaluation {
    distinctions: { tableauHonneur: boolean; encouragements: boolean; felicitations: boolean };
    discipline: {
        avertissementTravail: boolean;
        blameTravail: boolean;
        avertissementConduite: boolean;
        blameConduite: boolean;
        exclusionTemporaire: boolean;
    };
    finalDecision: string;
    appreciation: string;
}

export function evaluateAnnual(average: number, base = 20, level?: unknown): AnnualEvaluation {
    const avg = Number(average) || 0;
    const b = Number(base) > 0 ? Number(base) : 20;
    const ratio = avg / b;
    const primary = isPrimaryLevel(level);
    return {
        distinctions: {
            tableauHonneur: ratio >= 0.8,
            felicitations: ratio >= 0.7 && ratio < 0.8,
            encouragements: ratio >= 0.6 && ratio < 0.7,
        },
        discipline: {
            avertissementTravail: ratio >= 0.4 && ratio < 0.5,
            blameTravail: ratio < 0.4,
            avertissementConduite: false,
            blameConduite: false,
            exclusionTemporaire: false,
        },
        finalDecision: ratio >= 0.5 ? "Admis" : (primary ? "Ajourné" : "Redouble"),
        appreciation: getAppreciation(avg, b, level),
    };
}
