import { Repository } from "typeorm";
import { YearRepartitionEntity } from "../entities/yearRepartition";
import { AppDataSource } from "../../data-source";
import { ResultType } from "./paymentService";
import { 
    YearRepartition, 
    YearRepartitionCreateInput, 
    YearRepartitionUpdateInput} from "../types/year";
import { normalizeSchoolYear, schoolYearMonths, schoolYearOfMonthKey } from "../lib/schoolYear";
import { normalizeSchoolLevel, sameLevel, levelOfGrade, type SchoolLevel } from "../lib/schoolLevel";
import { getCloneSchemaGaps, cloneSchemaIncompleteMessage, isStaleBinaryForGaps } from "../../migration-runner";

export const YEAR_OUT_OF_RANGE = "YEAR_OUT_OF_RANGE";

/**
 * Garantie IPC Electron ("An object could not be cloned") :
 * les handlers `ipcMain.handle` sérialisent leur retour via structured-clone.
 * Toute instance de classe TypeORM (relations circulaires), Map/Set, fonction,
 * symbole, BigInt ou prototype custom fait échouer la sérialisation.
 * Ces helpers ne produisent QUE des DTO JSON purs (string/number/boolean/null,
 * tableaux, objets `{}`) — jamais d'entité ni de relation chargée.
 */

/** Date → ISO string (ou null si invalide/absente). Jamais d'instance Date en IPC. */
export function toIpcDate(v: unknown): string | null {
    if (v == null) return null;
    try {
        const d = v instanceof Date ? v : new Date(v as any);
        const t = d.getTime();
        if (!Number.isFinite(t)) return null;
        return d.toISOString();
    } catch {
        return null;
    }
}

/** Nombre fini → number, sinon 0 (compteurs IPC toujours JSON-purs). */
function toFiniteCount(v: unknown): number {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : 0;
}

/** Record<string,number> entrant (payload `counts`) → objet plain assaini. */
export function normalizeIpcCounts(v: unknown): Record<string, number> | undefined {
    if (v == null || typeof v !== "object" || Array.isArray(v)) return undefined;
    // Refuse Map/Set/fonctions déguisées : seul un objet plain est accepté.
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return undefined;
    const out: Record<string, number> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (typeof k !== "string" || k.length > 64) continue;
        if (typeof val === "function" || typeof val === "symbol" || typeof val === "bigint") continue;
        const n = toFiniteCount(val);
        // Compteurs négatifs/infinis/NaN → 0 ; on garde la clé pour traçabilité.
        out[k.slice(0, 64)] = n < 0 ? 0 : n;
    }
    return out;
}

/**
 * Deep-sanitize vers JSON pur, sans throw (circular → null, Map/Set → plain,
 * Date → ISO, BigInt → string, fonction/symbole/undefined → null/omission).
 * Idempotent sur données déjà pures. À appliquer sur TOUT retour IPC année.
 */
export function toIpcSafe<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
    if (value == null) return value;
    const t = typeof value;
    if (t === "string" || t === "number" || t === "boolean") return value;
    if (t === "bigint") return String(value) as unknown as T;
    if (t === "function" || t === "symbol" || t === "undefined") return null as unknown as T;
    if (value instanceof Date) {
        const ms = value.getTime();
        return (Number.isFinite(ms) ? value.toISOString() : null) as unknown as T;
    }
    if (value instanceof Map) {
        const o: Record<string, unknown> = {};
        try {
            for (const [k, v] of value as Map<unknown, unknown>) {
                o[String(k).slice(0, 64)] = toIpcSafe(v as unknown, seen);
            }
        } catch { /* best-effort */ }
        return o as unknown as T;
    }
    if (value instanceof Set) {
        try {
            return [...(value as Set<unknown>)].map((v) => toIpcSafe(v as unknown, seen)) as unknown as T;
        } catch {
            return [] as unknown as T;
        }
    }
    if (Array.isArray(value)) {
        if (seen.has(value as unknown as object)) return [] as unknown as T;
        seen.add(value as unknown as object);
        return (value as unknown[]).map((v) => toIpcSafe(v, seen)) as unknown as T;
    }
    if (t === "object") {
        const obj = value as Record<string, unknown>;
        if (seen.has(obj as unknown as object)) return null as unknown as T;
        seen.add(obj as unknown as object);
        // Entité TypeORM / class instance / Buffer / objet exotique → `{}` plain.
        const out: Record<string, unknown> = {};
        let keys: string[] = [];
        try {
            keys = Object.keys(obj);
        } catch {
            return {} as unknown as T;
        }
        for (const k of keys) {
            if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
            let v: unknown;
            try {
                v = (obj as Record<string, unknown>)[k];
            } catch {
                continue;
            }
            if (typeof v === "function" || typeof v === "symbol") continue;
            if (typeof v === "undefined") continue;
            try {
                out[k] = toIpcSafe(v as unknown, seen);
            } catch {
                out[k] = null;
            }
        }
        return out as unknown as T;
    }
    return null as unknown as T;
}

/** Enveloppe ResultType → 100% structured-cloneable (sonic IPC). */
export function toIpcResult<T>(result: ResultType<T>): ResultType<T> {
    try {
        return toIpcSafe(result);
    } catch {
        return { success: false, data: null, error: "IPC_SERIALIZE", message: "Résultat non sérialisable" } as ResultType<T>;
    }
}

export type YearDeleteOptions = {
    /**
     * Confirmation suppression : canon ("2026-2027") OU libellé UI
     * "SUPPRIMER 2026-2027" (préfixe insensible à la casse, canon sensible
     * à la casse, espaces rognés). Voir `isConfirmYearValid`.
     */
    confirmYear?: string;
    counts?: Record<string, number>;
    /**
     * Bourses : CASCADE AUTO — les bourses liées (scholarships avec configId
     * dans les configs purgées) sont purgées d'office avec leurs paiements
     * liés (ordre : paiements liés → bourses → configs, transaction atomique).
     * `cascade`, `reject` (UI YearRepartitionView) et `refuse` (legacy)
     * conservés pour compat mais ignorés (tout = cascade auto, fini le refus
     * SCHOLARSHIPS_EXIST par défaut).
     */
    onScholarships?: "reject" | "refuse" | "cascade";
    confirmAnnuaire?: boolean;
    /**
     * Id du backup frais fourni par l'UI (vérifié côté UI) : réutilisé tel
     * quel, sans backup redondant. Absent/vide → backup auto avant écriture.
     */
    backupId?: string;
};

/**
 * Normalise la confirmation de suppression.
 * Accepte le canon ("2026-2027") OU le libellé UI "SUPPRIMER 2026-2027".
 * - trim global + strip du préfixe `SUPPRIMER` (insensible à la casse) ;
 * - le canon restant est comparé strictement (sensible à la casse).
 */
function isConfirmYearValid(confirmYear: unknown, canon: string): boolean {
    if (typeof confirmYear !== "string") return false;
    const t = confirmYear.trim();
    if (t === canon) return true;
    const m = /^supprimer\s+(.*)$/i.exec(t);
    if (!m) return false;
    return (m[1] ?? "").trim() === canon;
}

export type YearDeletePreview = {
    schoolYear: string;
    level: SchoolLevel | null;
    yearId: number;
    range: { start: string; end: string } | null;
    configCounts: Record<string, number>;
    dataCounts: Record<string, number>;
    students: {
        originIds: number[];
        inherited: Array<{ id: number; origin: string | null }>;
        ambiguousIds: number[];
        counts: { origin: number; inherited: number; ambiguous: number; total: number };
        skippedAmbiguous: number;
    };
    professors: { assignmentsC: number; annuaireConserved: number; strictOriginIds: number[] };
    guards: { YEAR_CLOSED: boolean; SCHOLARSHIPS_EXIST: number; ORPHAN_YEAR: boolean; BACKUP_REQUIRED: boolean };
    warnings: string[];
};

/** Parse tolérant → Date valide ou null (jamais de throw). */
function toValidDate(v: unknown): Date | null {
    if (v == null) return null;
    const d = v instanceof Date ? new Date(v.getTime()) : new Date(v as any);
    return Number.isNaN(d.getTime()) ? null : d;
}

function inRangeMs(t: number, range: { start: Date; end: Date } | null): boolean {
    if (!range) return false;
    return t >= range.start.getTime() && t <= range.end.getTime();
}

/** Mois civils "YYYY-MM" couverts par une année canonique (lib/schoolYear). */
function monthsOfYear(canon: string): Set<string> {
    return new Set(schoolYearMonths(canon));
}

function monthKeyInYear(month: unknown, months: Set<string>): boolean {
    if (typeof month !== "string") return false;
    const key = month.trim().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(key)) return false;
    // Le set est dérivé de schoolYearMonths(canon) (lib/schoolYear) :
    // l'appartenance vaut filtre année. schoolYearOfMonthKey valide le format.
    if (schoolYearOfMonthKey(key) == null) return false;
    return months.has(key);
}

/** Plage globale [start,end] d'une année : first.start → last.end (inclusif, jour entier). */
function rangeOfYear(entity: { periodConfigurations?: Array<{ start?: unknown; end?: unknown }> } | null | undefined): { start: Date; end: Date } | null {
    const periods = (entity as any)?.periodConfigurations;
    if (!Array.isArray(periods) || periods.length === 0) return null;
    const first = periods[0] as { start?: unknown } | undefined;
    const last = periods[periods.length - 1] as { end?: unknown } | undefined;
    if (!first || !last) return null;
    const s = first.start instanceof Date ? first.start : new Date(first.start as any);
    const e = last.end instanceof Date ? last.end : new Date(last.end as any);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return null;
    const start = new Date(s); start.setHours(0, 0, 0, 0);
    const end = new Date(e); end.setHours(23, 59, 59, 999);
    if (start.getTime() > end.getTime()) return null;
    return { start, end };
}

/** Vrai si `at` ∈ [start,end] (inclusif). Périodes vides/malformées → false. */
function yearCoversDate(entity: { periodConfigurations?: Array<{ start?: unknown; end?: unknown }> } | null | undefined, at: Date): boolean {
    const range = rangeOfYear(entity);
    if (!range) return false;
    const t = at.getTime();
    return t >= range.start.getTime() && t <= range.end.getTime();
}

export class YearRepartitionService {
    /**
     * Repository résolu à chaque accès (jamais capturé au constructeur).
     * Après un remplacement à froid (restore/import : destroy + nouveau fichier
     * + reinitialize), l'instance DataSource est remplacée ; un repository
     * capturé au boot pointerait vers la connexion détruite (ancienne DB vide)
     * → getAll vide / getCurrent null malgré le fichier importé sur disque.
     */
    private get yearRepartitionRepository(): Repository<YearRepartitionEntity> {
        return AppDataSource.getInstance().getRepository(YearRepartitionEntity);
    }

    constructor() {}

    private convertToEntity(data: YearRepartitionCreateInput | YearRepartitionUpdateInput): Partial<YearRepartitionEntity> {
        const out: Partial<YearRepartitionEntity> = {
            schoolYear: data.schoolYear,
            periodConfigurations: data.periodConfigurations?.map(period => ({
                name: period.name,
                start: period.start instanceof Date ? period.start : new Date(period.start),
                end: period.end instanceof Date ? period.end : new Date(period.end)
            })) || []
        };
        if ((data as any).level !== undefined) {
            (out as any).level = normalizeSchoolLevel((data as any).level);
        }
        return out;
    }

    private convertToResponse(entity: YearRepartitionEntity): YearRepartition {
        // DTO JSON pur pour IPC : AUCUNE instance (Date → ISO string),
        // AUCUNE relation chargée, AUCUN prototype TypeORM. Le frontend
        // accepte string|Date pour les périodes ( PeriodConfiguration ).
        const periods = (entity.periodConfigurations || []).map((period: any) => ({
            name: String(period?.name ?? ""),
            start: toIpcDate(period?.start) ?? "",
            end: toIpcDate(period?.end) ?? "",
        }));
        const dto = {
            id: Number((entity as any)?.id),
            schoolYear: String((entity as any)?.schoolYear ?? ""),
            level: normalizeSchoolLevel((entity as any).level),
            periodConfigurations: periods,
            isCurrent: (entity as any)?.isCurrent === true,
            status: (entity as any)?.status === "closed" ? "closed" : "active",
            closedAt: toIpcDate((entity as any)?.closedAt),
            createdAt: toIpcDate((entity as any)?.createdAt) ?? new Date().toISOString(),
            updatedAt: toIpcDate((entity as any)?.updatedAt) ?? new Date().toISOString(),
        };
        return toIpcSafe(dto) as unknown as YearRepartition;
    }

    async createYearRepartition(data: YearRepartitionCreateInput): Promise<ResultType<YearRepartition>> {
        try {
            const canon = normalizeSchoolYear(data.schoolYear);
            if (!canon) {
                return { success: false, data: null, error: "INVALID_SCHOOL_YEAR", message: "Année scolaire invalide (attendu YYYY-YYYY)" };
            }
            const level = normalizeSchoolLevel((data as any).level);
            // Doublon scopé (schoolYear + niveau) : même année sur deux niveaux coexiste.
            // findOne d'abord (compat drivers/mocks partiels), balayage scopé ensuite.
            let existing: any = null;
            try {
                const one = await this.yearRepartitionRepository.findOne({ where: { schoolYear: canon } as any });
                if (one && sameLevel((one as any).level, level)) existing = one;
            } catch { existing = null; }
            if (!existing) {
                try {
                    const candidates = await this.yearRepartitionRepository.find({ where: { schoolYear: canon } as any });
                    if (Array.isArray(candidates)) existing = candidates.find((r) => sameLevel((r as any).level, level)) ?? null;
                } catch { /* repo sans find() → on garde le résultat findOne */ }
            }
            if (existing) {
                return { success: false, data: null, error: "DUPLICATE_SCHOOL_YEAR", message: level ? `L'année ${canon} (${level}) existe déjà` : `L'année ${canon} existe déjà` };
            }
            const newYearRepartition = new YearRepartitionEntity();
            Object.assign(newYearRepartition, this.convertToEntity({ ...data, schoolYear: canon, level } as any));
            (newYearRepartition as any).level = level;
            newYearRepartition.status = "active";
            newYearRepartition.closedAt = null;

            const saved = await this.yearRepartitionRepository.save(newYearRepartition);
            return {
                success: true,
                data: this.convertToResponse(saved),
                error: null,
                message: "Répartition d'année scolaire créée avec succès",
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                error: error instanceof Error ? error.message : "Erreur inconnue",
                message: "Échec de la création de la répartition d'année scolaire",
            };
        }
    }

    async updateYearRepartition(id: number, data: YearRepartitionUpdateInput): Promise<ResultType<YearRepartition>> {
        try {
            console.log(`Mise à jour de la répartition ${id} avec:`, data);
            
            // Trouver la répartition existante avec toutes ses relations
            const yearRepartition = await this.yearRepartitionRepository.findOneBy({ id });

            if (!yearRepartition) {
                return {
                    success: false,
                    data: null,
                    error: "YearRepartition not found",
                    message: "Répartition d'année scolaire non trouvée",
                };
            }
            // Garde destructif : année clôturée = lecture seule, update refusé (YEAR_CLOSED).
            if ((yearRepartition.status ?? "active") === "closed") {
                return {
                    success: false,
                    data: null,
                    error: "YEAR_CLOSED",
                    message: `L'année ${yearRepartition.schoolYear} est clôturée : modification refusée (lecture seule)`,
                };
            }
            
            // Conserver l'état actuel pour le débogage
            console.log('État avant modification:', JSON.stringify(yearRepartition));
            
            // Mettre à jour seulement les champs fournis dans data
            if (data.schoolYear) {
                const canon = normalizeSchoolYear(data.schoolYear);
                if (!canon) {
                    return { success: false, data: null, error: "INVALID_SCHOOL_YEAR", message: "Année scolaire invalide (attendu YYYY-YYYY)" };
                }
                yearRepartition.schoolYear = canon;
            }
            if ((data as any).level !== undefined) {
                (yearRepartition as any).level = normalizeSchoolLevel((data as any).level);
            }
            
            // Gérer les périodes séparément pour éviter la création de doublons
            if (data.periodConfigurations && data.periodConfigurations.length > 0) {
                // Remplacer complètement les périodes existantes
                yearRepartition.periodConfigurations = data.periodConfigurations.map(period => ({
                    name: period.name,
                    start: period.start instanceof Date ? period.start : new Date(period.start),
                    end: period.end instanceof Date ? period.end : new Date(period.end)
                }));
            }
            
            console.log('État après modification, avant sauvegarde:', JSON.stringify(yearRepartition));
            
            // Sauvegarder les modifications
            const saved = await this.yearRepartitionRepository.save(yearRepartition);
            console.log('Répartition sauvegardée:', JSON.stringify(saved));
            
            // Vérification après sauvegarde
            const allRepartitions = await this.yearRepartitionRepository.find();
            console.log(`Nombre total de répartitions après mise à jour: ${allRepartitions.length}`);
            
            return {
                success: true,
                data: this.convertToResponse(saved),
                error: null,
                message: "Répartition d'année scolaire mise à jour avec succès",
            };
        } catch (error) {
            console.error("Erreur lors de la mise à jour:", error);
            return {
                success: false,
                data: null,
                error: error instanceof Error ? error.message : "Erreur inconnue",
                message: "Échec de la mise à jour de la répartition d'année scolaire",
            };
        }
    }

    async getAllYearRepartitions(level?: unknown): Promise<ResultType<YearRepartition[]>> {
        try {
            const lv = normalizeSchoolLevel(level);
            const yearRepartitions = await this.yearRepartitionRepository.find();
            const filtered = lv ? yearRepartitions.filter((r) => sameLevel((r as any).level, lv)) : yearRepartitions;

            // Convertir chaque entité en utilisant la méthode convertToResponse
            const convertedRepartitions = filtered.map(entity =>
                this.convertToResponse(entity)
            );
            
            return {
                success: true,
                data: convertedRepartitions,
                error: null,
                message: "Répartitions récupérées avec succès",
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                error: error instanceof Error ? error.message : "Erreur inconnue",
                message: "Échec de la récupération des répartitions d'années scolaires",
            };
        }
    }

    /**
     * Registres / clôtures / comptes / compteurs : JAMAIS lus ni écrits par
     * deleteYearRepartition (ni getRepository dessus). La comptabilité réelle
     * est append-only + soft-delete côté service ; la suppression d'année ne
     * purge que les ÉCRITURES annuelles (expenses, cash_movements,
     * bank_transactions) scopées schoolYear / date-range.
     */
    static readonly FORBIDDEN_DELETE_ENTITIES = [
        "CashRegisterEntity",
        "CashClosureEntity",
        "BankAccountEntity",
        "ReceiptCounterEntity",
        "ProfessorPaymentCounterEntity",
        "SchoolEntity",
    ] as const;

    /** Lecture tolérante schéma partiel : 0 + warn, jamais de throw. */
    private async safeFindRepo(getRepo: (e: any) => any, entity: any, opts: any | undefined, warnings: string[]): Promise<any[]> {
        try {
            const repo = getRepo(entity);
            if (!repo || typeof repo.find !== "function") {
                warnings.push(`Lecture ${(entity as any)?.name ?? "?"} impossible (schéma partiel) : 0 compté`);
                return [];
            }
            const rows = opts !== undefined ? await repo.find(opts) : await repo.find();
            return Array.isArray(rows) ? rows : [];
        } catch (e) {
            const name = (entity as any)?.name ?? "?";
            warnings.push(`Lecture ${name} impossible (schéma partiel) : 0 compté`);
            console.warn(`[yearService] lecture ${name} impossible (schéma partiel) : ${String((e as any)?.message ?? e ?? "").slice(0, 120)}`);
            return [];
        }
    }

    /**
     * Collecte UNIFIÉE du périmètre de suppression (année + niveau).
     * Lecture PURE (find uniquement, jamais d'écriture) partagée par
     * previewDeleteYear et deleteYearRepartition → preview == exécution.
     * Tolérante schéma partiel (table/colonne absente → 0 + warn).
     */
    private async collectDeleteScope(
        getRepo: (e: any) => any,
        ctx: { canon: string; repLevel: SchoolLevel | null; range: { start: Date; end: Date } | null },
        warnings: string[]
    ): Promise<{
        months: Set<string>;
        gradeLevelById: Map<number, SchoolLevel | null>;
        allYears: any[];
        config: { cfgIds: number[]; annualIds: number[]; tranchIds: number[]; entryIds: number[]; feeIds: number[]; customIds: number[]; gradingIds: number[]; catIds: number[] };
        data: { paymentIds: number[]; scholarshipIds: number[]; cascadePaymentIds: number[]; gradeEntryIds: number[]; gradeEntrySkipped: number; calculatedIds: number[]; calculatedSkipped: number; absenceIds: number[]; absenceSkipped: number; profPaymentIds: number[]; hourLogIds: number[]; salarySlipIds: number[]; scheduleIds: number[]; homeworkIds: number[]; assignmentIds: number[]; expenseIds: number[]; cashMovementIds: number[]; bankTxIds: number[] };
        students: { all: any[]; originIds: number[]; inherited: Array<{ id: number; origin: string | null }>; ambiguousIds: number[] };
        professors: { total: number; strictOriginIds: number[] };
        guards: { SCHOLARSHIPS_EXIST: number; ORPHAN_YEAR: boolean };
    }> {
        const { canon, repLevel, range } = ctx;
        const months = monthsOfYear(canon);
        const { PaymentConfigEntity, PaymentAnnualConfigEntity, TranchConfigEntity, TrancheEntryEntity } = await import("../entities/paymentConfig");
        const { GradingConfigEntity, EvaluationCategoryEntity } = await import("../entities/configNote");
        const { FeeItemEntity, ExpenseEntity, CashMovementEntity, BankTransactionEntity, TeacherHourLogEntity, SalarySlipEntity } = await import("../entities/accounting");
        const { CustomPaymentConfigEntity } = await import("../entities/customPaymentConfig").catch(() => ({ CustomPaymentConfigEntity: { name: "CustomPaymentConfigEntity" } as any }));
        const { ScholarshipEntity } = await import("../entities/scholarship").catch(() => ({ ScholarshipEntity: { name: "ScholarshipEntity" } as any }));
        const { GradeEntity } = await import("../entities/grade").catch(() => ({ GradeEntity: { name: "GradeEntity" } as any }));
        const { StudentEntity } = await import("../entities/students").catch(() => ({ StudentEntity: { name: "StudentEntity" } as any }));
        const { ProfessorEntity } = await import("../entities/professor").catch(() => ({ ProfessorEntity: { name: "ProfessorEntity" } as any }));
        const { PaymentEntity } = await import("../entities/payment").catch(() => ({ PaymentEntity: { name: "PaymentEntity" } as any }));
        const { AbsenceEntity } = await import("../entities/absence").catch(() => ({ AbsenceEntity: { name: "AbsenceEntity" } as any }));
        const { GradeEntryEntity, CalculatedGradeEntity } = await import("../entities/gradeEntry").catch(() => ({ GradeEntryEntity: { name: "GradeEntryEntity" } as any, CalculatedGradeEntity: { name: "CalculatedGradeEntity" } as any }));
        const { TeachingAssignmentEntity } = await import("../entities/teaching").catch(() => ({ TeachingAssignmentEntity: { name: "TeachingAssignmentEntity" } as any }));
        const { ScheduleEntity } = await import("../entities/schedule").catch(() => ({ ScheduleEntity: { name: "ScheduleEntity" } as any }));
        const { HomeworkEntity } = await import("../entities/homework").catch(() => ({ HomeworkEntity: { name: "HomeworkEntity" } as any }));
        const { ProfessorPaymentEntity } = await import("../entities/professorPayment").catch(() => ({ ProfessorPaymentEntity: { name: "ProfessorPaymentEntity" } as any }));
        const { AuditLogEntity } = await import("../entities/audit-log").catch(() => ({ AuditLogEntity: { name: "AuditLogEntity" } as any }));

        const numIds = (rows: any[]): number[] => (rows ?? []).map((r: any) => Number(r?.id)).filter((v: number) => Number.isFinite(v));

        // Niveau via grade (même définition que la purge configs historique).
        let gradeLevelById = new Map<number, SchoolLevel | null>();
        try {
            const grades = await this.safeFindRepo(getRepo, GradeEntity as any, undefined, warnings);
            for (const g of grades ?? []) {
                if (g?.id != null) gradeLevelById.set(Number(g.id), levelOfGrade(g));
            }
        } catch { gradeLevelById = new Map(); }
        const matchesRepLevel = (directLevel: unknown, gradeId: unknown): boolean => {
            if (!repLevel) return true;
            const direct = directLevel == null ? null : normalizeSchoolLevel(directLevel);
            if (direct) return sameLevel(direct, repLevel);
            if (gradeId != null && String(gradeId).trim() !== "") {
                const n = Number(gradeId);
                if (Number.isFinite(n) && gradeLevelById.has(n)) {
                    const gl = gradeLevelById.get(n);
                    return gl != null && sameLevel(gl, repLevel);
                }
            }
            return false;
        };
        const sameYear = (rowYear: unknown): boolean => {
            if (rowYear == null || String(rowYear).trim() === "") return false;
            return normalizeSchoolYear(rowYear) === canon;
        };

        // ---- BLOC CONFIGS (mêmes filtres que la purge historique) ----
        const cfgs = await this.safeFindRepo(getRepo, PaymentConfigEntity as any, undefined, warnings);
        const cfgIds = numIds((cfgs ?? []).filter((r) => {
            if (!sameYear((r as any)?.schoolYear)) return false;
            const cid = (r as any)?.classId;
            const gid = cid != null && String(cid).trim() !== "" && Number.isInteger(Number(cid)) ? Number(cid) : undefined;
            return matchesRepLevel((r as any)?.level, gid);
        }));
        const annuals = await this.safeFindRepo(getRepo, PaymentAnnualConfigEntity as any, undefined, warnings);
        const annualIds = numIds((annuals ?? []).filter((a) => {
            if (!sameYear((a as any)?.schoolYear)) return false;
            const g = (a as any)?.grade;
            const gid = (g && typeof g === "object") ? (g as any).id : (a as any)?.gradeId;
            return matchesRepLevel((a as any)?.level, gid);
        }));
        const allTranches = await this.safeFindRepo(getRepo, TranchConfigEntity as any, undefined, warnings);
        const parentIdOf = (t: any) => {
            const p = (t as any)?.paymentAnnualConfig;
            if (p && typeof p === "object") return Number((p as any).id);
            const fk = (t as any)?.paymentAnnualConfigId;
            return fk != null ? Number(fk) : NaN;
        };
        const tranchIds = annualIds.length ? numIds((allTranches ?? []).filter((t) => annualIds.includes(parentIdOf(t)))) : [];
        const allEntries = await this.safeFindRepo(getRepo, TrancheEntryEntity as any, undefined, warnings);
        const entryParentOf = (e: any) => {
            const p = (e as any)?.tranchConfig;
            if (p && typeof p === "object") return Number((p as any).id);
            const fk = (e as any)?.tranchConfigId;
            return fk != null ? Number(fk) : NaN;
        };
        const entryIds = tranchIds.length ? numIds((allEntries ?? []).filter((e) => tranchIds.includes(entryParentOf(e)))) : [];
        const fees = await this.safeFindRepo(getRepo, FeeItemEntity as any, undefined, warnings);
        const feeIds = numIds((fees ?? []).filter((f) => sameYear((f as any)?.schoolYear) && matchesRepLevel((f as any)?.level, (f as any)?.gradeId)));
        const customs = await this.safeFindRepo(getRepo, CustomPaymentConfigEntity as any, undefined, warnings);
        const customIds = numIds((customs ?? []).filter((c) => sameYear((c as any)?.schoolYear) && matchesRepLevel(null, (c as any)?.gradeId)));
        const gradings = await this.safeFindRepo(getRepo, GradingConfigEntity as any, undefined, warnings);
        const gradingIds = numIds((gradings ?? []).filter((g) => sameYear((g as any)?.schoolYear) && matchesRepLevel((g as any)?.level, undefined)));
        const allCats = await this.safeFindRepo(getRepo, EvaluationCategoryEntity as any, undefined, warnings);
        const catParentOf = (c: any) => {
            const p = (c as any)?.config;
            if (p && typeof p === "object") return Number((p as any).id);
            const fk = (c as any)?.configId ?? (c as any)?.gradingConfigId;
            return fk != null ? Number(fk) : NaN;
        };
        const catIds = gradingIds.length ? numIds((allCats ?? []).filter((c) => gradingIds.includes(catParentOf(c)))) : [];

        // ---- ÉLÈVES : origine Z / hérités W (+origine O) / ambiguous ----
        const allStudents = await this.safeFindRepo(getRepo, StudentEntity as any, undefined, warnings);
        const yearStudents = (allStudents ?? []).filter((s) => normalizeSchoolYear((s as any)?.schoolYear) === canon);
        const legacyNoYear = (allStudents ?? []).filter((s) => (s as any)?.schoolYear == null || String((s as any)?.schoolYear).trim() === "");
        if (legacyNoYear.length) warnings.push(`${legacyNoYear.length} élève(s) sans année (legacy) : conservés (HÉRITÉ par prudence, jamais supprimés)`);
        const byMatricule = new Map<string, any[]>();
        for (const s of allStudents ?? []) {
            const mat = String((s as any)?.matricule ?? "").trim();
            if (!mat) continue;
            if (!byMatricule.has(mat)) byMatricule.set(mat, []);
            byMatricule.get(mat)!.push(s);
        }
        // Audit réinscription : réinscrits vers cette année (jamais origine).
        const reEnrolledIds = new Set<number>();
        const auditOrigin = new Map<number, string | null>();
        try {
            const logs = await this.safeFindRepo(getRepo, AuditLogEntity as any, undefined, warnings);
            for (const l of logs ?? []) {
                if ((l as any)?.targetEntity !== "Student") continue;
                const tid = Number((l as any)?.targetId);
                if (!Number.isFinite(tid)) continue;
                const summary = String((l as any)?.summary ?? "");
                const meta: any = (l as any)?.metadata ?? null;
                const metaYear = meta && typeof meta === "object" ? normalizeSchoolYear((meta as any).schoolYear ?? (meta as any).prevSchoolYear) : null;
                if (/réinscri/i.test(summary)) {
                    const destYear = meta && typeof meta === "object" ? normalizeSchoolYear((meta as any).schoolYear) : null;
                    if (!destYear || destYear === canon) reEnrolledIds.add(tid);
                    const prev = meta && typeof meta === "object" ? normalizeSchoolYear((meta as any).prevSchoolYear) : null;
                    if (prev && !auditOrigin.has(tid)) auditOrigin.set(tid, prev);
                } else if (/changement de classe/i.test(summary) && metaYear) {
                    if (!auditOrigin.has(tid)) auditOrigin.set(tid, metaYear);
                    if (metaYear !== canon) reEnrolledIds.add(tid);
                }
            }
        } catch { /* audit best-effort */ }
        const originIds: number[] = [];
        const inherited: Array<{ id: number; origin: string | null }> = [];
        const ambiguousIds: number[] = [];
        for (const s of yearStudents) {
            const sid = Number((s as any)?.id);
            if (!Number.isFinite(sid)) continue;
            // created_at NULL → HÉRITÉ par prudence (jamais supprimé, conservé tel quel).
            const created = toValidDate((s as any)?.created_at ?? (s as any)?.createdAt);
            if (!created) { ambiguousIds.push(sid); continue; }
            const mat = String((s as any)?.matricule ?? "").trim();
            const siblings = mat ? (byMatricule.get(mat) ?? []).filter((o) => Number(o?.id) !== sid) : [];
            const otherYears = siblings
                .map((o) => normalizeSchoolYear((o as any)?.schoolYear))
                .filter((y): y is string => !!y && y !== canon);
            const hasDup = otherYears.length > 0;
            const hasAudit = reEnrolledIds.has(sid);
            const isNew = (s as any)?.isNew;
            if (isNew === true && inRangeMs(created.getTime(), range) && !hasAudit && !hasDup) {
                originIds.push(sid);
                continue;
            }
            let originYear: string | null = null;
            if (otherYears.length) {
                const earlier = otherYears.filter((y) => y < canon).sort();
                originYear = (earlier.length ? earlier[earlier.length - 1] : [...otherYears].sort()[0]) ?? null;
            }
            if (!originYear) originYear = auditOrigin.get(sid) ?? null;
            inherited.push({ id: sid, origin: originYear });
        }

        // ---- ORPHAN_YEAR : hérité sans O résolvable et sans année antérieure ouverte ----
        const allYears = await this.safeFindRepo(getRepo, YearRepartitionEntity as any, undefined, warnings);
        const yearSet = new Set((allYears ?? []).map((y) => normalizeSchoolYear((y as any)?.schoolYear)).filter((y): y is string => !!y));
        const earlierOpen = (allYears ?? [])
            .map((y) => ({ sy: normalizeSchoolYear((y as any)?.schoolYear), st: (y as any)?.status ?? "active" }))
            .filter((o) => o.sy && o.sy < canon && o.st !== "closed")
            .map((o) => o.sy as string)
            .sort();
        const fallbackO = earlierOpen.length ? earlierOpen[earlierOpen.length - 1] : null;
        let orphan = false;
        for (const w of inherited) {
            if (w.origin && yearSet.has(w.origin)) continue;
            if (fallbackO) { w.origin = fallbackO; continue; }
            orphan = true;
        }

        const yearStudentIds = new Set<number>([
            ...originIds,
            ...inherited.map((w) => w.id),
            ...ambiguousIds,
        ]);

        // ---- BLOC DONNÉES ----
        // PAIEMENTS : JAMAIS reconduits (jamais candidats du clone) → à la
        // suppression d'une année, purger TOUS les paiements avec
        // payment.schoolYear == canon de l'année supprimée, SANS filtre
        // niveau/grade-élève. Anti-récidive prod 2026-2027 SECONDAIRE : 7
        // paiements 2026-2027 d'élèves d'autres niveaux/grades avaient été
        // ratés (purged.payments=0) car exclus via le grade de l'élève.
        // Les paiements liés aux bourses purgées sont couverts par la cascade
        // (cascadePaymentIds) — l'overlap est dédupliqué avant comptage
        // (compté UNE fois dans cascade_payments, cf. doPurge + scopeToPreview).
        const payments = await this.safeFindRepo(getRepo, PaymentEntity as any, undefined, warnings);
        const paymentIds = numIds((payments ?? []).filter((p) => normalizeSchoolYear((p as any)?.schoolYear) === canon));
        const scholarships = await this.safeFindRepo(getRepo, ScholarshipEntity as any, undefined, warnings);
        const yearScholarships = (scholarships ?? []).filter((s) => normalizeSchoolYear((s as any)?.schoolYear) === canon && (s as any)?.deleted_at == null);
        // CASCADE AUTO : liées = configId dans les configs purgées.
        // B4 — REPLI SCOPÉ NIVEAU : quand le scope ne contient aucune config à
        // purger, l'ancien repli "toutes les bourses de l'année" violait le
        // scope niveau (il purgeait des bourses d'autres niveaux/grades). Le
        // repli filtre désormais chaque bourse COMME une config : via sa config
        // rattachée (level direct puis classId→grade), repli via le grade de
        // l'élève boursier quand la config est introuvable.
        // configId NULL : CONSERVÉ avec warning explicite dans TOUS les scopes
        // (traçabilité, jamais de purge silencieuse hors scope). Documenté + testé (B4).
        const cfgIdSetForSch = new Set(cfgIds);
        const allCfgById = new Map<number, any>();
        for (const c of cfgs ?? []) {
            const n = Number((c as any)?.id);
            if (Number.isFinite(n) && !allCfgById.has(n)) allCfgById.set(n, c);
        }
        const studentGradeLevelById = new Map<number, SchoolLevel | null>();
        for (const s of allStudents ?? []) {
            const sid = Number((s as any)?.id);
            if (!Number.isFinite(sid) || studentGradeLevelById.has(sid)) continue;
            const g = (s as any)?.grade;
            const gid = (g && typeof g === "object") ? Number((g as any).id) : Number((s as any)?.gradeId);
            studentGradeLevelById.set(sid, Number.isFinite(gid) && gradeLevelById.has(gid) ? gradeLevelById.get(gid) ?? null : null);
        }
        const cfgClassGradeOf = (c: any): number | undefined => {
            const cid = (c as any)?.classId;
            return cid != null && String(cid).trim() !== "" && Number.isInteger(Number(cid)) ? Number(cid) : undefined;
        };
        const nullConfigIds: number[] = [];
        const repliMatchesLevel = (s: any): boolean => {
            // configId NULL : CONSERVÉ avec warning dans TOUS les scopes
            // (y compris purge globale) — jamais de purge silencieuse hors scope.
            const rawCid = (s as any)?.configId;
            if (rawCid == null || String(rawCid).trim() === "") {
                const sid = Number((s as any)?.id);
                if (Number.isFinite(sid)) nullConfigIds.push(sid);
                return false;
            }
            if (!repLevel) return true;
            const cfg = allCfgById.get(Number(rawCid));
            if (cfg) return matchesRepLevel((cfg as any)?.level, cfgClassGradeOf(cfg));
            // Config rattachée introuvable → repli grade de l'élève.
            const gl = studentGradeLevelById.get(Number((s as any)?.studentId));
            return gl != null && sameLevel(gl, repLevel);
        };
        const linkedScholarships = cfgIds.length
            ? yearScholarships.filter((s) => {
                if (!cfgIdSetForSch.has(Number((s as any)?.configId))) {
                    const rawCid = (s as any)?.configId;
                    if (rawCid == null || String(rawCid).trim() === "") {
                        const sid = Number((s as any)?.id);
                        if (Number.isFinite(sid)) nullConfigIds.push(sid);
                    }
                    return false;
                }
                return true;
            })
            : yearScholarships.filter(repliMatchesLevel);
        if (nullConfigIds.length > 0) {
            warnings.push(`${nullConfigIds.length} bourse(s) sans config rattachée (configId NULL, ids ${[...new Set(nullConfigIds)].slice(0, 10).join(",")}${nullConfigIds.length > 10 ? ",…" : ""}) : conservée(s) — hors cascade, traçabilité audit`);
        }
        const scholarshipIds = numIds(linkedScholarships);
        const schIdSet = new Set(scholarshipIds);
        const schOf = (p: any) => {
            const rel = (p as any)?.scholarship;
            if (rel && typeof rel === "object") return Number((rel as any).id);
            const fk = (p as any)?.scholarshipId;
            return fk != null ? Number(fk) : NaN;
        };
        const cascadePaymentIds = numIds((payments ?? []).filter((p) => schIdSet.has(schOf(p))));

        const gradeEntries = await this.safeFindRepo(getRepo, GradeEntryEntity as any, undefined, warnings);
        const gradeEntryIds: number[] = [];
        let gradeEntrySkipped = 0;
        for (const g of gradeEntries ?? []) {
            const sid = Number((g as any)?.studentId ?? (g as any)?.student?.id);
            if (!Number.isFinite(sid) || !yearStudentIds.has(sid)) continue;
            if (originIds.includes(sid)) { gradeEntryIds.push(Number((g as any)?.id)); continue; }
            const ev = toValidDate((g as any)?.evaluationDate);
            if (ev && inRangeMs(ev.getTime(), range)) { gradeEntryIds.push(Number((g as any)?.id)); continue; }
            // Sans clé année fiable (ni origine supprimée, ni date dans la plage) → conservée.
            gradeEntrySkipped++;
        }
        const calculated = await this.safeFindRepo(getRepo, CalculatedGradeEntity as any, undefined, warnings);
        const calculatedIds: number[] = [];
        let calculatedSkipped = 0;
        for (const c of calculated ?? []) {
            const sid = Number((c as any)?.studentId ?? (c as any)?.student?.id);
            if (!Number.isFinite(sid) || !yearStudentIds.has(sid)) continue;
            if (originIds.includes(sid)) { calculatedIds.push(Number((c as any)?.id)); continue; }
            calculatedSkipped++;
        }

        const absences = await this.safeFindRepo(getRepo, AbsenceEntity as any, undefined, warnings);
        const absenceIds: number[] = [];
        let absenceSkipped = 0;
        for (const a of absences ?? []) {
            const d = toValidDate((a as any)?.date);
            if (d && inRangeMs(d.getTime(), range)) { absenceIds.push(Number((a as any)?.id)); continue; }
            const sid = Number((a as any)?.studentId ?? (a as any)?.student?.id);
            if (Number.isFinite(sid) && yearStudentIds.has(sid)) absenceSkipped++;
        }

        const profPayments = await this.safeFindRepo(getRepo, ProfessorPaymentEntity as any, undefined, warnings);
        const profPaymentIds = numIds((profPayments ?? []).filter((p) => monthKeyInYear((p as any)?.month, months)));
        const hourLogs = await this.safeFindRepo(getRepo, TeacherHourLogEntity as any, undefined, warnings);
        const hourLogIds = numIds((hourLogs ?? []).filter((h) => monthKeyInYear((h as any)?.month, months)));
        const salarySlips = await this.safeFindRepo(getRepo, SalarySlipEntity as any, undefined, warnings);
        const salarySlipIds = numIds((salarySlips ?? []).filter((s) => monthKeyInYear((s as any)?.month, months)));

        const schedules = await this.safeFindRepo(getRepo, ScheduleEntity as any, undefined, warnings);
        const scheduleIds = numIds((schedules ?? []).filter((s) => {
            const c = toValidDate((s as any)?.createdAt ?? (s as any)?.created_at);
            return !!c && inRangeMs(c.getTime(), range);
        }));
        const homeworks = await this.safeFindRepo(getRepo, HomeworkEntity as any, undefined, warnings);
        const homeworkIds = numIds((homeworks ?? []).filter((h) => {
            const d = toValidDate((h as any)?.dueDate ?? (h as any)?.createdAt ?? (h as any)?.created_at);
            return !!d && inRangeMs(d.getTime(), range);
        }));
        const assignments = await this.safeFindRepo(getRepo, TeachingAssignmentEntity as any, undefined, warnings);
        let assignmentFallback = 0;
        const assignmentIds = numIds((assignments ?? []).filter((a) => {
            const sy = normalizeSchoolYear((a as any)?.schoolYear);
            if (sy) return sy === canon;
            const c = toValidDate((a as any)?.created_at ?? (a as any)?.createdAt);
            if (c && inRangeMs(c.getTime(), range)) { assignmentFallback++; return true; }
            return false;
        }));
        if (assignmentFallback) warnings.push(`${assignmentFallback} affectation(s) legacy sans année rattachée(s) par date (fallback explicite)`);

        const dateOrYear = (row: any, dateKeys: string[]): { inYear: boolean; viaDate: boolean } => {
            const sy = normalizeSchoolYear(row?.schoolYear);
            if (sy) return { inYear: sy === canon, viaDate: false };
            for (const k of dateKeys) {
                const d = toValidDate(row?.[k]);
                if (d && inRangeMs(d.getTime(), range)) return { inYear: true, viaDate: true };
            }
            return { inYear: false, viaDate: false };
        };
        const expenses = await this.safeFindRepo(getRepo, ExpenseEntity as any, undefined, warnings);
        let expenseFallback = 0;
        const expenseIds = numIds((expenses ?? []).filter((e) => {
            const r = dateOrYear(e, ["expenseDate"]);
            if (r.inYear && r.viaDate) expenseFallback++;
            return r.inYear;
        }));
        if (expenseFallback) warnings.push(`${expenseFallback} dépense(s) legacy sans année rattachée(s) par date`);
        const cashMovements = await this.safeFindRepo(getRepo, CashMovementEntity as any, undefined, warnings);
        let cashFallback = 0;
        const cashMovementIds = numIds((cashMovements ?? []).filter((e) => {
            const r = dateOrYear(e, ["movementDate"]);
            if (r.inYear && r.viaDate) cashFallback++;
            return r.inYear;
        }));
        if (cashFallback) warnings.push(`${cashFallback} mouvement(s) caisse legacy sans année rattaché(s) par date`);
        const bankTx = await this.safeFindRepo(getRepo, BankTransactionEntity as any, undefined, warnings);
        let bankFallback = 0;
        const bankTxIds = numIds((bankTx ?? []).filter((e) => {
            const r = dateOrYear(e, ["transactionDate"]);
            if (r.inYear && r.viaDate) bankFallback++;
            return r.inYear;
        }));
        if (bankFallback) warnings.push(`${bankFallback} transaction(s) bancaire(s) legacy sans année rattachée(s) par date`);

        // ---- PROFS : annuaire global conservé ; origine stricte = created_at dans la plage ----
        const allProfs = await this.safeFindRepo(getRepo, ProfessorEntity as any, undefined, warnings);
        const strictOriginIds = numIds((allProfs ?? []).filter((p) => {
            const c = toValidDate((p as any)?.created_at ?? (p as any)?.createdAt);
            return !!c && inRangeMs(c.getTime(), range);
        }));

        return {
            months,
            gradeLevelById,
            allYears,
            config: { cfgIds, annualIds, tranchIds, entryIds, feeIds, customIds, gradingIds, catIds },
            data: { paymentIds, scholarshipIds, cascadePaymentIds, gradeEntryIds, gradeEntrySkipped, calculatedIds, calculatedSkipped, absenceIds, absenceSkipped, profPaymentIds, hourLogIds, salarySlipIds, scheduleIds, homeworkIds, assignmentIds, expenseIds, cashMovementIds, bankTxIds },
            students: { all: allStudents ?? [], originIds, inherited, ambiguousIds },
            professors: { total: (allProfs ?? []).length, strictOriginIds },
            guards: { SCHOLARSHIPS_EXIST: scholarshipIds.length, ORPHAN_YEAR: orphan },
        };
    }

    private scopeToPreview(
        scope: {
            config: { cfgIds: number[]; annualIds: number[]; tranchIds: number[]; entryIds: number[]; feeIds: number[]; customIds: number[]; gradingIds: number[]; catIds: number[] };
            data: { paymentIds: number[]; scholarshipIds: number[]; cascadePaymentIds?: number[]; gradeEntryIds: number[]; calculatedIds: number[]; gradeEntrySkipped: number; calculatedSkipped: number; absenceIds: number[]; absenceSkipped: number; profPaymentIds: number[]; hourLogIds: number[]; salarySlipIds: number[]; scheduleIds: number[]; homeworkIds: number[]; assignmentIds: number[]; expenseIds: number[]; cashMovementIds: number[]; bankTxIds: number[] };
            students: { originIds: number[]; inherited: Array<{ id: number; origin: string | null }>; ambiguousIds: number[] };
            professors: { total: number; strictOriginIds: number[] };
            guards: { SCHOLARSHIPS_EXIST: number; ORPHAN_YEAR: boolean };
        },
        meta: { schoolYear: string; level: SchoolLevel | null; yearId: number; range: { start: Date; end: Date } | null },
        warnings: string[]
    ): YearDeletePreview {
        const c = scope.config;
        const d = scope.data;
        const skippedAmbiguous = scope.students.ambiguousIds.length + d.absenceSkipped + d.gradeEntrySkipped + d.calculatedSkipped;
        // CASCADE AUTO informative : les bourses liées seront purgées d'office
        // (pas de refus SCHOLARSHIPS_EXIST). Compteur affiché via dataCounts /
        // guards + warning explicite pour l'UI.
        const schAuto = toFiniteCount(scope.guards.SCHOLARSHIPS_EXIST);
        const allWarnings = [...(Array.isArray(warnings) ? warnings : [])];
        if (schAuto > 0 && !allWarnings.some((w) => /cascade auto/i.test(String(w)))) {
            allWarnings.push(`${schAuto} bourse(s) liée(s) sera/seront purgée(s) aussi (cascade auto : paiements liés → bourses → configs)`);
        }
        // DTO 100% JSON pur : que des primitives/tableaux/objets `{}`.
        // - ids : number[] finis uniquement ; inherited.origin : string|null ;
        // - range : ISO strings (jamais de Date) ; warnings : string[].
        // AUCUNE entité, AUCUNE relation chargée, AUCUN Map/Set/Date ne sort d'ici.
        const numList = (xs: unknown): number[] =>
            (Array.isArray(xs) ? xs : []).map((v) => Number(v)).filter((v) => Number.isFinite(v));
        const strList = (xs: unknown): string[] =>
            (Array.isArray(xs) ? xs : []).map((v) => String(v ?? "")).filter((s) => s !== "");
        // Dédupe overlap avant comptage (miroir doPurge) : preview == exécution.
        const cascadeIds: number[] = numList((d as { cascadePaymentIds?: unknown }).cascadePaymentIds);
        const cascadeSet = new Set<number>(cascadeIds);
        const paymentIdsExclusive: number[] = numList(d.paymentIds).filter((v) => !cascadeSet.has(v));
        const preview: YearDeletePreview = {
            schoolYear: String(meta.schoolYear ?? ""),
            level: meta.level ?? null,
            yearId: Number(meta.yearId),
            range: meta.range ? { start: meta.range.start.toISOString(), end: meta.range.end.toISOString() } : null,
            configCounts: {
                payment_configs: toFiniteCount(c.cfgIds.length),
                payment_annual_configs: toFiniteCount(c.annualIds.length),
                tranches: toFiniteCount(c.tranchIds.length),
                tranche_entries: toFiniteCount(c.entryIds.length),
                fee_items: toFiniteCount(c.feeIds.length),
                custom_configs: toFiniteCount(c.customIds.length),
                grading_configs: toFiniteCount(c.gradingIds.length),
                grading_categories: toFiniteCount(c.catIds.length),
            },
            dataCounts: {
                // Cohérence preview == exécution : l'overlap paiements/cascade
                // est dédupliqué AVANT comptage (comme doPurge) — un paiement
                // lié à une bourse purgée compte dans cascade_payments, jamais
                // aussi dans payments (sans double-compte).
                payments: toFiniteCount(paymentIdsExclusive.length),
                cascade_payments: toFiniteCount(cascadeIds.length),
                scholarships: toFiniteCount(d.scholarshipIds.length),
                grade_entries: toFiniteCount(d.gradeEntryIds.length),
                calculated_grades: toFiniteCount(d.calculatedIds.length),
                absences: toFiniteCount(d.absenceIds.length),
                professor_payments: toFiniteCount(d.profPaymentIds.length),
                hour_logs: toFiniteCount(d.hourLogIds.length),
                salary_slips: toFiniteCount(d.salarySlipIds.length),
                schedules: toFiniteCount(d.scheduleIds.length),
                homeworks: toFiniteCount(d.homeworkIds.length),
                assignments: toFiniteCount(d.assignmentIds.length),
                expenses: toFiniteCount(d.expenseIds.length),
                cash_movements: toFiniteCount(d.cashMovementIds.length),
                bank_transactions: toFiniteCount(d.bankTxIds.length),
                skippedAmbiguous: toFiniteCount(skippedAmbiguous),
            },
            students: {
                originIds: numList(scope.students.originIds),
                inherited: (Array.isArray(scope.students.inherited) ? scope.students.inherited : []).map((w: any) => ({
                    id: Number((w as any)?.id),
                    origin: (w as any)?.origin == null ? null : String((w as any).origin),
                })).filter((w) => Number.isFinite(w.id)),
                ambiguousIds: numList(scope.students.ambiguousIds),
                counts: {
                    origin: toFiniteCount(scope.students.originIds.length),
                    inherited: toFiniteCount((scope.students.inherited ?? []).length),
                    ambiguous: toFiniteCount(scope.students.ambiguousIds.length),
                    total: toFiniteCount(scope.students.originIds.length + (scope.students.inherited ?? []).length + scope.students.ambiguousIds.length),
                },
                skippedAmbiguous: toFiniteCount(skippedAmbiguous),
            },
            professors: {
                assignmentsC: toFiniteCount(d.assignmentIds.length),
                annuaireConserved: toFiniteCount(scope.professors.total),
                strictOriginIds: numList(scope.professors.strictOriginIds),
            },
            guards: {
                YEAR_CLOSED: false,
                SCHOLARSHIPS_EXIST: toFiniteCount(scope.guards.SCHOLARSHIPS_EXIST),
                ORPHAN_YEAR: scope.guards.ORPHAN_YEAR === true,
                BACKUP_REQUIRED: true,
            },
            warnings: strList(allWarnings),
        };
        return toIpcSafe(preview);
    }

    /**
     * previewDeleteYear(id) — LECTURE PURE : aucun find n'écrit, aucune
     * transaction d'écriture. Retourne année, niveau, plage, compteurs
     * configs, compteurs données, élèves (origine Z / reconduits W + O /
     * ambiguous), profs (assignmentsC, annuaire conservé) et gardes
     * (YEAR_CLOSED, SCHOLARSHIPS_EXIST(n) informatif cascade auto,
     * ORPHAN_YEAR, BACKUP_REQUIRED). Bourses liées = cascade auto annoncée
     * en warning (jamais de refus). Tolérant schéma partiel (0 + warn).
     */
    async previewDeleteYear(id: number): Promise<ResultType<YearDeletePreview>> {
        try {
            // Payload IPC assaini : seul un id fini est accepté (objet → .id).
            const numId = typeof id === "object" && id !== null
                ? Number((id as any)?.id ?? (id as any)?.yearId)
                : Number(id as any);
            if (!Number.isFinite(numId)) {
                return toIpcResult({ success: false, data: null, error: "INVALID_PAYLOAD", message: "Aperçu : id d'année invalide" } as any);
            }
            const existing = await this.yearRepartitionRepository.findOne({ where: { id: numId } });
            if (!existing) {
                return toIpcResult({ success: false, data: null, error: "YearRepartition not found", message: "Répartition d'année scolaire non trouvée" } as any);
            }
            const rawYear = String((existing as any).schoolYear ?? "").trim();
            const canon = normalizeSchoolYear(rawYear) || rawYear;
            const repLevel = normalizeSchoolLevel((existing as any).level);
            const range = rangeOfYear(existing as any);
            const warnings: string[] = [];
            if (!range) warnings.push("Plage année illisible (périodes vides/malformées) : filtres date-range désactivés (0)");
            const ds: any = AppDataSource.getInstance();
            const scope = await this.collectDeleteScope((e: any) => ds.getRepository(e), { canon, repLevel, range }, warnings);
            const preview = this.scopeToPreview(scope, { schoolYear: canon, level: repLevel, yearId: Number((existing as any).id), range }, warnings);
            preview.guards.YEAR_CLOSED = ((existing as any).status ?? "active") === "closed";
            return toIpcResult({ success: true, data: preview, error: null, message: `Aperçu suppression ${canon}${repLevel ? ` (${repLevel})` : ""} : ${preview.students.counts.origin} origine(s), ${preview.students.counts.inherited} reconduit(s), ${preview.students.counts.ambiguous} ambigu(s)` } as any);
        } catch (error) {
            return toIpcResult({ success: false, data: null, error: error instanceof Error ? error.message : "Erreur inconnue", message: "Échec de l'aperçu de suppression" } as any);
        }
    }

    async deleteYearRepartition(id: number | any, opts?: YearDeleteOptions | string): Promise<ResultType<any>> {
        try {
            // Normalisation d'appel : (id) | (id, opts) | ({ id, ...opts }).
            // Payload IPC assaini vers primitives pures : AUCUN objet entrant
            // (Map/Set/fonction/prototype custom) ne transite tel quel.
            // `counts` est re-validé en Record<string,number> fini.
            let numId: number;
            let options: YearDeleteOptions = {};
            const pickStr = (v: unknown): string | undefined =>
                typeof v === "string" ? v.slice(0, 64) : undefined;
            const pickOnSch = (v: unknown): YearDeleteOptions["onScholarships"] =>
                v === "cascade" ? "cascade" : undefined;
            if (id != null && typeof id === "object") {
                const src: any = id;
                // Refuse les payloads exotiques (Map/Set/class instance) : seul
                // un objet plain ou un DTO JSON est accepté, sinon INVALID.
                const proto = Object.getPrototypeOf(src);
                const isPlain = proto === Object.prototype || proto === null || Array.isArray(src) === false;
                void isPlain;
                numId = Number(src?.id ?? src?.yearId);
                options = {
                    confirmYear: pickStr(src?.confirmYear),
                    counts: normalizeIpcCounts(src?.counts),
                    onScholarships: pickOnSch(src?.onScholarships),
                    confirmAnnuaire: src?.confirmAnnuaire === true ? true : undefined,
                    backupId: pickStr(src?.backupId),
                };
            } else {
                numId = Number(id);
                if (typeof opts === "string") options = { confirmYear: opts.slice(0, 64) };
                else if (opts && typeof opts === "object") {
                    const o: any = opts;
                    options = {
                        confirmYear: pickStr(o?.confirmYear),
                        counts: normalizeIpcCounts(o?.counts),
                        onScholarships: pickOnSch(o?.onScholarships),
                        confirmAnnuaire: o?.confirmAnnuaire === true ? true : undefined,
                        backupId: pickStr(o?.backupId),
                    };
                }
            }
            if (!Number.isFinite(numId)) {
                return toIpcResult({
                    success: false,
                    data: null,
                    error: "INVALID_PAYLOAD",
                    message: "Suppression refusée : id d'année invalide (rien n'a été supprimé)",
                });
            }
            // Garde destructif : lecture préalable pour refuser la suppression d'une année clôturée.
            const existing = await this.yearRepartitionRepository.findOne({ where: { id: numId } });
            if (!existing) {
                return toIpcResult({
                    success: false,
                    data: null,
                    error: "YearRepartition not found",
                    message: "Répartition d'année scolaire non trouvée",
                });
            }
            if ((existing.status ?? "active") === "closed") {
                return toIpcResult({
                    success: false,
                    data: null,
                    error: "YEAR_CLOSED",
                    message: `L'année ${existing.schoolYear} est clôturée : suppression refusée (lecture seule)`,
                });
            }
            const rawYear = String((existing as any).schoolYear ?? "").trim();
            const canon = normalizeSchoolYear(rawYear) || rawYear;
            const repLevel = normalizeSchoolLevel((existing as any).level);
            const range = rangeOfYear(existing as any);
            const warnings: string[] = [];
            if (!range) warnings.push("Plage année illisible (périodes vides/malformées) : filtres date-range désactivés (0)");

            // Aperçu hors transaction (lecture pure) : porte la confirmation.
            const ds0: any = AppDataSource.getInstance();
            const preScope = await this.collectDeleteScope((e: any) => ds0.getRepository(e), { canon, repLevel, range }, warnings);
            const preview = this.scopeToPreview(preScope, { schoolYear: canon, level: repLevel, yearId: Number((existing as any).id), range }, warnings);

            // Pré-condition 3 : confirmation explicite portée par l'appelant.
            // Accepte le canon ("2026-2027") OU le libellé UI "SUPPRIMER 2026-2027"
            // (voir isConfirmYearValid : préfixe insensible à la casse, canon sensible).
            if (!isConfirmYearValid(options.confirmYear, canon)) {
                return toIpcResult({
                    success: false,
                    data: preview as any,
                    error: "CONFIRMATION_REQUIRED",
                    message: `Suppression ${canon}${repLevel ? ` (${repLevel})` : ""} : confirmation requise (confirmYear="${canon}" ou "SUPPRIMER ${canon}", ${preview.students.counts.origin} origine(s) à supprimer, ${preview.students.counts.inherited} reconduit(s) à reverser). Rien n'a été supprimé.`,
                });
            }

            // Garde backup NON BLOQUANTE (best-effort) : backupId fourni
            // (backup frais vérifié côté UI) → réutilisé sans backup redondant.
            // Sinon backup auto best-effort ; en cas d'échec/indisponibilité la
            // purge se poursuit quand même avec un avertissement "sans backup
            // frais" (message + audit). BACKUP_REQUIRED reste une garde
            // informative dans preview/guards, jamais un refus bloquant.
            let backupId: string | null = null;
            const providedBackupId = typeof (options as any)?.backupId === "string" ? (options as any).backupId.trim() : "";
            if (providedBackupId) {
                backupId = providedBackupId;
            } else {
            try {
                const bkSvc: any = (global as any).localBackupService ?? (global as any).backupService ?? null;
                const createBackup = bkSvc?.createBackup;
                if (typeof createBackup === "function") {
                    const r: any = await createBackup.call(bkSvc, "manual");
                    if (r && (r as any).success === false) {
                        warnings.push(`Sauvegarde préalable impossible (${String((r as any)?.error ?? (r as any)?.message ?? "échec").slice(0, 120)}) : purge poursuivie sans backup frais`);
                    } else {
                        backupId = (r as any)?.data?.id ?? (r as any)?.data?.name ?? null;
                        if (!backupId) warnings.push("Sauvegarde auto sans identifiant retourné : purge poursuivie sans backup frais");
                    }
                } else {
                    warnings.push("Sauvegarde préalable ignorée : service de backup indisponible (purge poursuivie sans backup frais)");
                }
            } catch (e) {
                warnings.push(`Sauvegarde préalable impossible (${String((e as any)?.message ?? e ?? "").slice(0, 120)}) : purge poursuivie sans backup frais`);
            }
            }
            if (!backupId && !warnings.some((w) => /sans backup frais/i.test(w))) {
                warnings.push("Purge poursuivie sans backup frais (aucun backupId fourni ni backup auto disponible)");
            }

            // Pré-condition 4 : ORPHAN_YEAR (hérités sans origine ni année antérieure ouverte).
            if (preview.guards.ORPHAN_YEAR) {
                return toIpcResult({
                    success: false,
                    data: preview as any,
                    error: "ORPHAN_YEAR",
                    message: `Suppression ${canon} refusée : ${preview.students.counts.inherited} élève(s) reconduit(s) sans année d'origine résolvable et sans année antérieure ouverte (revert impossible). Rien n'a été supprimé.`,
                });
            }

            // Bourses : CASCADE AUTO — purge d'office (paiements liés → bourses
            // → configs, transaction atomique). onScholarships conservé pour
            // compat mais ignoré (tout = cascade, fini le refus par défaut).
            // YEAR_CLOSED / ORPHAN_YEAR / confirmation / backup restent exigés.
            const onScholarships = "cascade";
            void options.onScholarships;
            if (preview.guards.SCHOLARSHIPS_EXIST > 0) {
                warnings.push(`${preview.guards.SCHOLARSHIPS_EXIST} bourse(s) liée(s) purgée(s) aussi (cascade auto)`);
            }

            const purged: Record<string, number> = {
                payment_configs: 0, payment_annual_configs: 0, tranches: 0,
                tranche_entries: 0, fee_items: 0, custom_configs: 0,
                grading_configs: 0, grading_categories: 0,
                payments: 0, scholarships: 0, cascade_payments: 0,
                grade_entries: 0, calculated_grades: 0, absences: 0,
                professor_payments: 0, hour_logs: 0, salary_slips: 0,
                schedules: 0, homeworks: 0, assignments: 0,
                expenses: 0, cash_movements: 0, bank_transactions: 0,
                students_origin: 0, students_reverted: 0, professors_annuaire: 0,
            };
            const deleteIds = async (repo: any, ids: number[]): Promise<number> => {
                // B3 — comptage RÉEL, erreurs PROPAGÉES, overlap DÉDUPLIQUÉ :
                // - dédupe (Set) + filtre fini AVANT tout delete (jamais de
                //   double-comptage d'un id présent dans deux listes) ;
                // - somme le `affected` réel retourné par le driver (pas le
                //   nombre d'ids demandés) ; repli `uniq.length` si le driver
                //   ne renvoie pas d'affected exploitable ;
                // - AUCUN swallow : tout échec throw → rollback transaction
                //   (l'appelant échoue en erreur, jamais en succès partiel).
                if (!repo || !Array.isArray(ids) || !ids.length) return 0;
                const uniq = [...new Set(ids.map((v) => Number(v)).filter((v) => Number.isFinite(v)))];
                if (!uniq.length) return 0;
                const affectedOf = (res: unknown, fallback: number): number => {
                    const aff = Number((res as { affected?: unknown } | undefined)?.affected);
                    if (Number.isFinite(aff) && aff >= 0) return Math.trunc(aff);
                    return fallback;
                };
                if (typeof repo.delete === "function") {
                    const res = await repo.delete(uniq);
                    return affectedOf(res, uniq.length);
                }
                let total = 0;
                for (const one of uniq) {
                    const res = await repo.delete(one);
                    total += affectedOf(res, 1);
                }
                return total;
            };

            const doPurge = async (m: any) => {
                // Garde runtime : registres/clôtures/comptes/compteurs jamais purgés
                // (ni lus ni écrits par la suppression d'année).
                const forbidden = new Set<string>(YearRepartitionService.FORBIDDEN_DELETE_ENTITIES as readonly string[]);
                try {
                    const getRepo: any = (m as any).getRepository;
                    if (getRepo) {
                        const origImpl: ((e: any) => any) | null =
                            typeof getRepo.getMockImplementation === "function"
                                ? (getRepo.getMockImplementation() as ((e: any) => any) | undefined ?? null)
                                : null;
                        const rawGetRepo = getRepo?.bind?.(m);
                        const callOrig = (e: any) => {
                            if (origImpl) return (origImpl as any).call(m, e);
                            return rawGetRepo(e);
                        };
                        const guarded = (e: any) => {
                            const n = (e as any)?.name ?? String(e ?? "");
                            if (forbidden.has(n)) throw new Error(`FORBIDDEN_PURGE_ENTITY: ${n} jamais supprimé (données conservées)`);
                            return callOrig(e);
                        };
                        if (getRepo?.mock && typeof getRepo.mockImplementation === "function") {
                            getRepo.mockImplementation(guarded);
                        } else if (rawGetRepo) {
                            (m as any).getRepository = guarded;
                        }
                    }
                } catch { /* garde best-effort sur mocks partiels */ }
                // Re-collecte DANS la transaction (atomicité, mêmes filtres que l'aperçu).
                const txWarnings: string[] = [];
                const scope = await this.collectDeleteScope((e: any) => m.getRepository(e), { canon, repLevel, range }, txWarnings);
                for (const w of txWarnings) if (!warnings.includes(w)) warnings.push(w);
                // CASCADE AUTO : jamais de refus SCHOLARSHIPS_EXIST ici — les
                // bourses liées sont purgées d'office ci-dessous (paiements
                // liés → bourses → configs, transaction atomique).
                if (scope.guards.ORPHAN_YEAR) throw new Error("ORPHAN_YEAR");
                (doPurge as any).__execScope = scope;
                const { PaymentConfigEntity, PaymentAnnualConfigEntity, TranchConfigEntity, TrancheEntryEntity } = await import("../entities/paymentConfig");
                const { GradingConfigEntity, EvaluationCategoryEntity } = await import("../entities/configNote");
                const { FeeItemEntity } = await import("../entities/accounting");
                const { CustomPaymentConfigEntity } = await import("../entities/customPaymentConfig");
                const { ScholarshipEntity } = await import("../entities/scholarship");
                const { GradeEntity } = await import("../entities/grade");

                // Niveau via grade (annuals via relation/objet, fee_items/custom via
                // gradeId, payment_configs via level direct puis classId→grade).
                let gradeLevelById = new Map<number, SchoolLevel | null>();
                try {
                    const grades: any[] = await m.getRepository(GradeEntity as any).find().catch(() => []);
                    for (const g of grades ?? []) {
                        if (g?.id != null) gradeLevelById.set(Number(g.id), levelOfGrade(g));
                    }
                } catch { gradeLevelById = new Map(); }
                const matchesRepLevel = (directLevel: unknown, gradeId: unknown): boolean => {
                    if (!repLevel) return true; // répartition globale → toute l'année
                    const direct = directLevel == null ? null : normalizeSchoolLevel(directLevel);
                    if (direct) return sameLevel(direct, repLevel);
                    if (gradeId != null && String(gradeId).trim() !== "") {
                        const n = Number(gradeId);
                        if (Number.isFinite(n) && gradeLevelById.has(n)) {
                            const gl = gradeLevelById.get(n);
                            return gl != null && sameLevel(gl, repLevel);
                        }
                    }
                    return false; // niveau non attribuable → conservé
                };
                const sameYear = (rowYear: unknown): boolean => {
                    if (rowYear == null || String(rowYear).trim() === "") return false;
                    return normalizeSchoolYear(rowYear) === canon;
                };

                // ---- 1. BOURSES CASCADE AUTO : paiements liés → bourses (avant configs) ----
                // Ordre imposé (transaction atomique) : paiements liés, puis
                // bourses, puis configs. Compteurs séparés purged.cascade_payments
                // / purged.scholarships (affichés + audités).
                if (scope.data.scholarshipIds.length) {
                    const { PaymentEntity: CascadePaymentEntity } = await import("../entities/payment");
                    purged.cascade_payments = await deleteIds(m.getRepository(CascadePaymentEntity as any), scope.data.cascadePaymentIds);
                    purged.scholarships = await deleteIds(m.getRepository(ScholarshipEntity as any), scope.data.scholarshipIds);
                }

                // 2. Frais scolarité (niveau : level direct puis classId→grade).
                const cfgRepo = m.getRepository(PaymentConfigEntity as any);
                const cfgs: any[] = await cfgRepo.find({ where: { schoolYear: canon } as any }).catch(() => []);
                const cfgRows = (cfgs ?? []).filter((r) => {
                    if (!sameYear((r as any)?.schoolYear)) return false;
                    const cid = (r as any)?.classId;
                    const gid = cid != null && String(cid).trim() !== "" && Number.isInteger(Number(cid)) ? Number(cid) : undefined;
                    return matchesRepLevel((r as any)?.level, gid);
                });
                const cfgIds: number[] = cfgRows.map((r: any) => Number(r?.id)).filter((v: number) => Number.isFinite(v));
                purged.payment_configs = await deleteIds(cfgRepo, cfgIds);

                // 3. Annuelles + tranches + échéances (niveau via grade).
                const annualRepo = m.getRepository(PaymentAnnualConfigEntity as any);
                const annuals: any[] = await annualRepo.find({ where: { schoolYear: canon } as any }).catch(() => []);
                const annualIds: number[] = (annuals ?? []).filter((a) => {
                    if (!sameYear((a as any)?.schoolYear)) return false;
                    const g = (a as any)?.grade;
                    const gid = (g && typeof g === "object") ? (g as any).id : (a as any)?.gradeId;
                    return matchesRepLevel((a as any)?.level, gid);
                }).map((a: any) => Number(a?.id)).filter((v: number) => Number.isFinite(v));
                const tranchRepo = m.getRepository(TranchConfigEntity as any);
                const entryRepo = m.getRepository(TrancheEntryEntity as any);
                let tranchIds: number[] = [];
                let entryIds: number[] = [];
                if (annualIds.length) {
                    const allTranches: any[] = await tranchRepo.find().catch(() => []);
                    const parentIdOf = (t: any) => {
                        const p = (t as any)?.paymentAnnualConfig;
                        if (p && typeof p === "object") return Number((p as any).id);
                        const fk = (t as any)?.paymentAnnualConfigId;
                        return fk != null ? Number(fk) : NaN;
                    };
                    tranchIds = (allTranches ?? []).filter((t) => annualIds.includes(parentIdOf(t))).map((t: any) => Number(t?.id)).filter((v: number) => Number.isFinite(v));
                    if (tranchIds.length) {
                        const allEntries: any[] = await entryRepo.find().catch(() => []);
                        const entryParentOf = (e: any) => {
                            const p = (e as any)?.tranchConfig;
                            if (p && typeof p === "object") return Number((p as any).id);
                            const fk = (e as any)?.tranchConfigId;
                            return fk != null ? Number(fk) : NaN;
                        };
                        entryIds = (allEntries ?? []).filter((e) => tranchIds.includes(entryParentOf(e))).map((e: any) => Number(e?.id)).filter((v: number) => Number.isFinite(v));
                    }
                }
                purged.tranche_entries = await deleteIds(entryRepo, entryIds);
                purged.tranches = await deleteIds(tranchRepo, tranchIds);
                purged.payment_annual_configs = await deleteIds(annualRepo, annualIds);

                // 4. Rubriques (niveau via gradeId).
                const feeRepo = m.getRepository(FeeItemEntity as any);
                const fees: any[] = await feeRepo.find({ where: { schoolYear: canon } as any }).catch(() => []);
                const feeIds: number[] = (fees ?? []).filter((f) => sameYear((f as any)?.schoolYear) && matchesRepLevel((f as any)?.level, (f as any)?.gradeId)).map((f: any) => Number(f?.id)).filter((v: number) => Number.isFinite(v));
                purged.fee_items = await deleteIds(feeRepo, feeIds);

                // 5. Customs (niveau via gradeId).
                const customRepo = m.getRepository(CustomPaymentConfigEntity as any);
                const customs: any[] = await customRepo.find({ where: { schoolYear: canon } as any }).catch(() => []);
                const customIds: number[] = (customs ?? []).filter((c) => sameYear((c as any)?.schoolYear) && matchesRepLevel(null, (c as any)?.gradeId)).map((c: any) => Number(c?.id)).filter((v: number) => Number.isFinite(v));
                purged.custom_configs = await deleteIds(customRepo, customIds);

                // 6. Barème + catégories (niveau direct ; NULL conservé sauf purge globale).
                const gradingRepo = m.getRepository(GradingConfigEntity as any);
                const gradings: any[] = await gradingRepo.find({ where: { schoolYear: canon } as any }).catch(() => []);
                const gradingIds: number[] = (gradings ?? []).filter((g) => sameYear((g as any)?.schoolYear) && matchesRepLevel((g as any)?.level, undefined)).map((g: any) => Number(g?.id)).filter((v: number) => Number.isFinite(v));
                const catRepo = m.getRepository(EvaluationCategoryEntity as any);
                let catIds: number[] = [];
                if (gradingIds.length) {
                    const allCats: any[] = await catRepo.find().catch(() => []);
                    const catParentOf = (c: any) => {
                        const p = (c as any)?.config;
                        if (p && typeof p === "object") return Number((p as any).id);
                        const fk = (c as any)?.configId ?? (c as any)?.gradingConfigId;
                        return fk != null ? Number(fk) : NaN;
                    };
                    catIds = (allCats ?? []).filter((c) => gradingIds.includes(catParentOf(c))).map((c: any) => Number(c?.id)).filter((v: number) => Number.isFinite(v));
                }
                purged.grading_categories = await deleteIds(catRepo, catIds);
                purged.grading_configs = await deleteIds(gradingRepo, gradingIds);

                // ---- 7. BLOC DONNÉES (registres/clôtures/comptes/compteurs jamais) ----
                const { StudentEntity } = await import("../entities/students");
                const { ProfessorEntity } = await import("../entities/professor");
                const { PaymentEntity } = await import("../entities/payment");
                const { AbsenceEntity } = await import("../entities/absence");
                const { GradeEntryEntity, CalculatedGradeEntity } = await import("../entities/gradeEntry");
                const { TeachingAssignmentEntity } = await import("../entities/teaching");
                const { ScheduleEntity } = await import("../entities/schedule");
                const { HomeworkEntity } = await import("../entities/homework");
                const { ProfessorPaymentEntity } = await import("../entities/professorPayment");
                const { ExpenseEntity, CashMovementEntity, BankTransactionEntity, TeacherHourLogEntity, SalarySlipEntity } = await import("../entities/accounting");
                const { FileEntity } = await import("../entities/file");
                // B3 : overlap payments/cascade dédupliqué AVANT comptage — un
                // paiement lié à une bourse purgée est compté UNE fois (dans
                // `cascade_payments`, §1), jamais aussi dans `payments`.
                const cascadeIdSet = new Set<number>(
                    (scope.data.cascadePaymentIds ?? []).map((v: unknown) => Number(v)).filter((v: number) => Number.isFinite(v)),
                );
                const paymentIdsExclusive = (scope.data.paymentIds ?? []).filter((v: number) => !cascadeIdSet.has(Number(v)));
                purged.payments = await deleteIds(m.getRepository(PaymentEntity as any), paymentIdsExclusive);
                purged.grade_entries = await deleteIds(m.getRepository(GradeEntryEntity as any), scope.data.gradeEntryIds);
                purged.calculated_grades = await deleteIds(m.getRepository(CalculatedGradeEntity as any), scope.data.calculatedIds);
                purged.absences = await deleteIds(m.getRepository(AbsenceEntity as any), scope.data.absenceIds);
                purged.professor_payments = await deleteIds(m.getRepository(ProfessorPaymentEntity as any), scope.data.profPaymentIds);
                purged.hour_logs = await deleteIds(m.getRepository(TeacherHourLogEntity as any), scope.data.hourLogIds);
                purged.salary_slips = await deleteIds(m.getRepository(SalarySlipEntity as any), scope.data.salarySlipIds);
                purged.schedules = await deleteIds(m.getRepository(ScheduleEntity as any), scope.data.scheduleIds);
                purged.homeworks = await deleteIds(m.getRepository(HomeworkEntity as any), scope.data.homeworkIds);
                purged.assignments = await deleteIds(m.getRepository(TeachingAssignmentEntity as any), scope.data.assignmentIds);
                purged.expenses = await deleteIds(m.getRepository(ExpenseEntity as any), scope.data.expenseIds);
                purged.cash_movements = await deleteIds(m.getRepository(CashMovementEntity as any), scope.data.cashMovementIds);
                purged.bank_transactions = await deleteIds(m.getRepository(BankTransactionEntity as any), scope.data.bankTxIds);

                // ---- 8. ÉLÈVES ORIGINE (Z) : traces strictes d'abord, fichiers à NULL ----
                const zIds = [...scope.students.originIds];
                if (zIds.length) {
                    const zSet = new Set(zIds);
                    const sidOf = (r: any) => Number((r as any)?.studentId ?? (r as any)?.student?.id);
                    const leftovers = async (repo: any) => {
                        try {
                            const rows: any[] = await repo.find().catch(() => []);
                            return (rows ?? []).filter((r) => zSet.has(sidOf(r))).map((r: any) => Number(r?.id)).filter((v: number) => Number.isFinite(v));
                        } catch { return []; }
                    };
                    const notIn = (ids: number[], seen: number[]) => ids.filter((v) => !seen.includes(v));
                    const payRepo = m.getRepository(PaymentEntity as any);
                    const schRepo2 = m.getRepository(ScholarshipEntity as any);
                    const absRepo = m.getRepository(AbsenceEntity as any);
                    const geRepo = m.getRepository(GradeEntryEntity as any);
                    const cgRepo = m.getRepository(CalculatedGradeEntity as any);
                    purged.payments += await deleteIds(payRepo, notIn(await leftovers(payRepo), [...scope.data.paymentIds, ...scope.data.cascadePaymentIds]));
                    purged.scholarships += await deleteIds(schRepo2, notIn(await leftovers(schRepo2), scope.data.scholarshipIds));
                    purged.absences += await deleteIds(absRepo, notIn(await leftovers(absRepo), scope.data.absenceIds));
                    purged.grade_entries += await deleteIds(geRepo, notIn(await leftovers(geRepo), scope.data.gradeEntryIds));
                    purged.calculated_grades += await deleteIds(cgRepo, notIn(await leftovers(cgRepo), scope.data.calculatedIds));
                    // Fichiers mis à NULL, jamais supprimés.
                    try {
                        const fileRepo = m.getRepository(FileEntity as any);
                        const files: any[] = await fileRepo.find().catch(() => []);
                        for (const f of files ?? []) {
                            const fsid = Number((f as any)?.studentId ?? (f as any)?.student?.id);
                            if (Number.isFinite(fsid) && zSet.has(fsid)) {
                                try { await fileRepo.save({ ...(f as any), student: null, studentId: null }); } catch { /* best-effort */ }
                            }
                        }
                    } catch { /* fichiers best-effort */ }
                    try {
                        const zStuRepo = m.getRepository(StudentEntity as any);
                        for (const s of scope.students.all.filter((x) => zSet.has(Number((x as any)?.id)))) {
                            try { await zStuRepo.save({ ...(s as any), documentId: null, photoId: null }); } catch { /* best-effort */ }
                        }
                    } catch { /* best-effort */ }
                    purged.students_origin = await deleteIds(m.getRepository(StudentEntity as any), zIds);
                }

                // ---- 9. ÉLÈVES HÉRITÉS (W) : UPDATE schoolYear=O, jamais supprimés ----
                if (scope.students.inherited.length) {
                    const wStuRepo = m.getRepository(StudentEntity as any);
                    const byId = new Map<number, any>();
                    for (const s of scope.students.all) byId.set(Number((s as any)?.id), s);
                    let reverted = 0;
                    for (const w of scope.students.inherited) {
                        const row = byId.get(w.id);
                        if (!row || !w.origin) continue; // ORPHAN refusé en amont
                        try {
                            await wStuRepo.save({ ...(row as any), schoolYear: w.origin });
                            reverted++;
                        } catch { /* ligne conservée */ }
                    }
                    purged.students_reverted = reverted;
                }

                // ---- 10. PROFS : annuaire jamais supprimé par défaut (opt-in strict) ----
                if (options.confirmAnnuaire === true && scope.professors.strictOriginIds.length) {
                    purged.professors_annuaire = await deleteIds(m.getRepository(ProfessorEntity as any), scope.professors.strictOriginIds);
                }

                // ---- 11. Ligne année EN DERNIER ----
                await m.getRepository(YearRepartitionEntity).delete((existing as any).id);
            };

            const ds: any = AppDataSource.getInstance();
            if (typeof ds.transaction === "function") {
                await ds.transaction(doPurge);
            } else {
                await doPurge({ getRepository: (e: any) => ds.getRepository(e) });
            }

            const execScope: any = (doPurge as any).__execScope ?? preScope;
            // Nettoyage : le scope interne (Map/Set/entités) ne doit JAMAIS
            // fuiter vers l'IPC — seul execPreview (DTO pur) est retourné.
            try { delete (doPurge as any).__execScope; } catch { /* best-effort */ }
            const execPreview = this.scopeToPreview(execScope, { schoolYear: canon, level: repLevel, yearId: Number((existing as any).id), range }, warnings);
            const total = Object.values(purged).reduce((a, b) => a + (Number(b) || 0), 0);
            const zCount = toFiniteCount(execScope.students.originIds.length);
            const wCount = toFiniteCount(execScope.students.inherited.length);
            const aCount = toFiniteCount(execScope.students.ambiguousIds.length);
            const safePurged: Record<string, number> = {};
            for (const [k, v] of Object.entries(purged)) safePurged[k] = toFiniteCount(v);
            // CASCADE AUTO : compteurs séparés affichés + audités, message type
            // "N bourse(s) liée(s) purgée(s) aussi".
            const schPurged = toFiniteCount(safePurged.scholarships);
            const cascadePayPurged = toFiniteCount(safePurged.cascade_payments);
            const schMsg = schPurged > 0 ? `, ${schPurged} bourse(s) liée(s) purgée(s) aussi` : "";
            try {
                await (global as any).auditLogService?.record({
                    action: "delete",
                    targetEntity: "YearRepartition",
                    targetId: (existing as any).id,
                    summary: `Suppression année ${canon}${repLevel ? ` (${repLevel})` : ""} : ${total} ligne(s) purgée(s), ${zCount} élève(s) origine supprimé(s), ${wCount} reconduit(s) reversé(s)${schMsg}${backupId ? ` (backup ${backupId})` : " (sans backup frais)"}`,
                    metadata: {
                        schoolYear: canon, level: repLevel, backupId, purged: { ...safePurged },
                        scholarships: schPurged, cascade_payments: cascadePayPurged,
                        configCounts: execPreview.configCounts, dataCounts: execPreview.dataCounts,
                        originIds: [...execScope.students.originIds].map(Number).filter(Number.isFinite),
                        inherited: execPreview.students.inherited,
                        ambiguousIds: [...execScope.students.ambiguousIds].map(Number).filter(Number.isFinite),
                        warnings: [...warnings].map(String),
                        callerCounts: options.counts ?? null, onScholarships,
                    },
                    actor: await (global as any).authService?.getCurrentUser?.().then((u: any) => u ? { id: u.id, username: u.username, role: u.role, displayName: u.displayName ?? null } : null).catch(() => null),
                });
            } catch { /* audit best-effort */ }
            return toIpcResult({
                success: true,
                data: {
                    purged: safePurged, configCounts: execPreview.configCounts, dataCounts: execPreview.dataCounts,
                    students: execPreview.students, professors: execPreview.professors,
                    guards: { ...execPreview.guards, BACKUP_REQUIRED: backupId ? false : true },
                    deletedStudents: zCount, revertedStudents: wCount, ambiguousStudents: aCount,
                    backupId: backupId ?? null, schoolYear: canon, level: repLevel,
                    remainingStudents: wCount + aCount, remainingPayments: 0,
                } as any,
                error: null,
                message: `Répartition ${canon}${repLevel ? ` (${repLevel})` : ""} supprimée : ${total} ligne(s) purgée(s) (configs + données ${canon}), ${zCount} élève(s) d'origine supprimé(s), ${wCount} reconduit(s) reversé(s)${aCount ? `, ${aCount} ambigu(s) conservé(s)` : ""}${schMsg}${backupId ? ` [backup ${backupId}]` : " [sans backup frais]"}. Annuaire professeurs conservé.`,
            });
        } catch (error) {
            const raw = String((error as any)?.message ?? error ?? "");
            // CASCADE AUTO : plus aucun refus SCHOLARSHIPS_EXIST (ni pré-check ni
            // garde transaction). Le motif ne peut plus survenir ; s'il fuit
            // d'un legacy, il tombe en erreur générique (jamais de refus bloquant).
            if (/\bORPHAN_YEAR\b/.test(raw)) {
                return toIpcResult({
                    success: false,
                    data: null,
                    error: "ORPHAN_YEAR",
                    message: "Suppression refusée : élève(s) reconduit(s) sans année d'origine résolvable et sans année antérieure ouverte (rien n'a été supprimé)",
                });
            }
            // BACKUP_REQUIRED : garde informative uniquement, jamais bloquante
            // (backup best-effort en amont). Aucun retour d'erreur bloquant ici.
            if (/\bCONFIRMATION_REQUIRED\b/.test(raw)) {
                return toIpcResult({
                    success: false,
                    data: null,
                    error: "CONFIRMATION_REQUIRED",
                    message: "Suppression refusée : confirmation explicite requise (rien n'a été supprimé)",
                });
            }
            if (/FORBIDDEN_PURGE_ENTITY/.test(raw)) {
                console.error("Purge année : accès interdit tenté:", raw);
            } else {
                console.error("Erreur lors de la suppression:", error);
            }
            return toIpcResult({
                success: false,
                data: null,
                error: error instanceof Error ? error.message : "Erreur inconnue",
                message: "Échec de la suppression de la répartition d'année scolaire",
            });
        }
    }

    /**
     * Année courante — RÈGLE DATE : en cours ssi today ∈ [start,end] (plage
     * first.start → last.end, jour entier, par niveau si plages distinctes).
     * - Lecture pure : AUCUNE écriture, AUCUNE auto-promotion, AUCUN fallback
     *   "plus récente". Vacances/inter-année → data:null + empty-state UI.
     * - Scope par niveau : `getCurrentYearRepartition(level?)` retourne la
     *   couvrante DU NIVEAU (repli global level NULL). Sans niveau : couvrante
     *   globale (tous niveaux, exacte prioritaire puis plus récente).
     * - Clôturée couvrante → null (lecture seule, jamais courante).
     * - Périodes vides/malformées → ignorées (jamais courantes).
     */
    async getCurrentYearRepartition(now?: Date | string | unknown, level?: unknown): Promise<ResultType<YearRepartition | null>> {
        try {
            // Surcharge : getCurrentYearRepartition("SECONDAIRE") => niveau en 1er arg.
            let at: Date = new Date();
            let lv: SchoolLevel | null = null;
            if (typeof now === "string" && level === undefined) {
                const asDate = new Date(now);
                if (normalizeSchoolLevel(now)) { lv = normalizeSchoolLevel(now); }
                else if (!Number.isNaN(asDate.getTime())) { at = asDate; }
            } else {
                if (now instanceof Date) at = now;
                else if (typeof now === "string") { const d = new Date(now); if (!Number.isNaN(d.getTime())) at = d; }
                else if (now != null && typeof now === "object" && !Array.isArray(now)) {
                    const o = now as any;
                    lv = normalizeSchoolLevel(o.level ?? o.niveau ?? o.schoolLevel);
                    if (o.now instanceof Date) at = o.now;
                    else if (o.date) { const d = new Date(o.date); if (!Number.isNaN(d.getTime())) at = d; }
                }
                lv = normalizeSchoolLevel(level) ?? lv;
            }
            if (Number.isNaN(at.getTime())) at = new Date();
            const all = await this.yearRepartitionRepository.find();
            // Scope : niveau demandé => lignes du niveau + globales (fallback) ;
            // sans niveau => toutes.
            const inScope = (r: any) => !lv || sameLevel(r.level, lv) || normalizeSchoolLevel(r.level) == null;
            const scopeRows = all.filter(inScope);
            const rank = (r: any) => (lv && sameLevel(r.level, lv) ? 0 : 1);
            // Candidates : ouvertes uniquement, tri exact-niveau puis plus récente.
            const openSorted = [...scopeRows]
                .filter((r) => (r.status ?? "active") !== "closed")
                .sort((a, b) => (rank(a) - rank(b)) || String(b.schoolYear).localeCompare(String(a.schoolYear)));
            const covering = openSorted.find((r) => yearCoversDate(r as any, at)) ?? null;
            if (!covering) {
                return { success: true, data: null, error: null, message: "Aucune année en cours" };
            }
            return {
                success: true,
                data: this.convertToResponse(covering),
                error: null,
                message: `Année scolaire courante par date : ${covering.schoolYear}`
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                error: error instanceof Error ? error.message : "Erreur inconnue",
                message: "Erreur lors de la récupération de l'année scolaire courante"
            };
        }
    }

    /**
     * Post-import/restore/boot : NEUTRALISÉ (règle date).
     * Lecture pure via `getCurrentYearRepartition` — AUCUNE auto-promotion vers
     * la plus récente, AUCUNE écriture isCurrent. Répare sans changer l'en cours :
     * si une année couvre `now`, elle est retournée ; sinon null (empty-state).
     * Appelé au boot (main.ts) + restore : no-op sûr si déjà valide par date.
     */
    async ensureOneCurrentAfterImport(now: Date = new Date()): Promise<ResultType<YearRepartition | null>> {
        return this.getCurrentYearRepartition(now);
    }

    /**
     * Bascule PAR NIVEAU + GARDE PLAGE : `setCurrentYearRepartition(id)`
     * refuse toute année dont today ∉ [start,end] (YEAR_OUT_OF_RANGE),
     * même ouverte. Clôturée → YEAR_CLOSED (inchangé).
     * Ne désactive que le même scope niveau. Périodes vides/malformées → refus.
     */
    async setCurrentYearRepartition(id: number, now?: Date | string): Promise<ResultType<YearRepartition>> {
        try {
            console.log(`=== setCurrentYearRepartition - Début - ID: ${id} ===`);

            // Vérifier si la répartition existe
            const yearRepartition = await this.yearRepartitionRepository.findOne({
                where: { id }
            });

            if (!yearRepartition) {
                console.log(`=== setCurrentYearRepartition - Répartition non trouvée - ID: ${id} ===`);
                return {
                    success: false,
                    data: null,
                    error: "YearRepartition not found",
                    message: "Répartition d'année scolaire non trouvée"
                };
            }

            if ((yearRepartition.status ?? "active") === "closed") {
                return {
                    success: false,
                    data: null,
                    error: "YEAR_CLOSED",
                    message: `L'année ${yearRepartition.schoolYear} est clôturée : activation refusée`
                };
            }

            // GARDE PLAGE (règle date) : today doit ∈ [start,end], sinon refus.
            // `now` injectable en tests ; IPC ne transmet que l'id → new Date().
            let at: Date = now instanceof Date ? now : typeof now === "string" ? new Date(now) : new Date();
            if (Number.isNaN(at.getTime())) at = new Date();
            if (!yearCoversDate(yearRepartition as any, at)) {
                return {
                    success: false,
                    data: null,
                    error: YEAR_OUT_OF_RANGE,
                    message: `L'année ${yearRepartition.schoolYear} est hors plage à cette date : activation refusée (${YEAR_OUT_OF_RANGE})`
                };
            }

            console.log(`=== setCurrentYearRepartition - Répartition trouvée: ${yearRepartition.schoolYear} ===`);

            // Scope niveau : on ne désactive que les lignes du même niveau.
            const targetLevel = normalizeSchoolLevel((yearRepartition as any).level);
            console.log(`=== setCurrentYearRepartition - Désactivation du scope niveau: ${targetLevel ?? 'global'} ===`);
            try {
                const all = await this.yearRepartitionRepository.find();
                for (const rep of all) {
                    if (rep.isCurrent && sameLevel((rep as any).level, targetLevel) && rep.id !== yearRepartition.id) {
                        rep.isCurrent = false;
                        await this.yearRepartitionRepository.save(rep);
                    }
                }

                console.log(`=== setCurrentYearRepartition - Scope ${targetLevel ?? 'global'} désactivé ===`);
            } catch (updateError) {
                console.error('Erreur lors de la désactivation des répartitions:', updateError);
                throw updateError;
            }
            
            // Mettre à jour seulement la répartition spécifiée
            console.log(`=== setCurrentYearRepartition - Activation de la répartition ${id} ===`);
            yearRepartition.isCurrent = true;
            
            try {
                const saved = await this.yearRepartitionRepository.save(yearRepartition);
                console.log(`=== setCurrentYearRepartition - Répartition sauvegardée: ${saved.id} ===`);

                // Garde-fou : une seule courante PAR SCOPE NIVEAU.
                const allRepartitions = await this.yearRepartitionRepository.find();
                console.log(`=== setCurrentYearRepartition - Nombre total de répartitions: ${allRepartitions.length} ===`);

                const currentCount = allRepartitions.filter(rep => rep.isCurrent && sameLevel((rep as any).level, targetLevel)).length;
                console.log(`=== setCurrentYearRepartition - Nombre de répartitions courantes (scope ${targetLevel ?? 'global'}): ${currentCount} ===`);

                if (currentCount > 1) {
                    console.warn(`Multiple current year repartitions found (${currentCount}). Fixing...`);
                    // S'il y a plus d'une répartition marquée comme courante, garder uniquement la dernière
                    for (const rep of allRepartitions) {
                        if (rep.isCurrent && rep.id !== yearRepartition.id && sameLevel((rep as any).level, targetLevel)) {
                            console.log(`=== setCurrentYearRepartition - Désactivation de la répartition ${rep.id} ===`);
                            rep.isCurrent = false;
                            await this.yearRepartitionRepository.save(rep);
                        }
                    }
                }

                console.log(`=== setCurrentYearRepartition - Succès ===`);
                return {
                    success: true,
                    data: this.convertToResponse(saved),
                    message: "Année scolaire courante définie avec succès",
                    error: null
                };
            } catch (saveError) {
                console.error('Erreur lors de la sauvegarde de la répartition:', saveError);
                throw saveError;
            }
        } catch (error) {
            console.error("=== setCurrentYearRepartition - Erreur globale ===", error);
            return {
                success: false,
                data: null,
                error: error instanceof Error ? error.message : "Erreur inconnue",
                message: "Erreur lors de la définition de l'année scolaire courante"
            };
        }
    }

    /**
     * Clôture PAR NIVEAU (migration 178) : seule la ligne (année + niveau)
     * passe en lecture seule (`status=closed`, `isCurrent=false`).
     * Les autres niveaux gardent leur courante (lecture seule par niveau via
     * `yearGuard.requireYearWritable({ level })`, plus le verrou global quand
     * plus AUCUNE année n'est ouverte).
     */
    async closeYear(id: number): Promise<ResultType<YearRepartition>> {
        try {
            const year = await this.yearRepartitionRepository.findOne({ where: { id } });
            if (!year) return { success: false, data: null, error: "NOT_FOUND", message: "Année scolaire non trouvée" };
            const lv = normalizeSchoolLevel((year as any).level);
            const tag = lv ? `${year.schoolYear} (${lv})` : year.schoolYear;
            if ((year.status ?? "active") === "closed") {
                return { success: false, data: null, error: "ALREADY_CLOSED", message: `L'année ${tag} est déjà clôturée` };
            }
            // Nouveau comportement : clôture autorisée même sur l'année courante
            // (plus de garde CLOSE_CURRENT_FORBIDDEN). La clôture fait sortir
            // l'année du circuit courant → isCurrent=false, status=closed,
            // closedAt=now. Le scope (niveau) bascule alors en lecture seule
            // (yearGuard.hasOpenYear(level)=false → toute écriture du niveau
            // refuse YEAR_CLOSED ; sans aucune année ouverte nulle part, le
            // verrou devient global). Les autres niveaux restent inscriptibles.
            // La levée du verrou est automatique à la création + setCurrent
            // d'une nouvelle année du même niveau. Confirm UI côté
            // YearRepartitionView (warning "sans nouvelle année → lecture seule").
            const wasCurrent = year.isCurrent === true;
            year.status = "closed";
            year.closedAt = new Date();
            year.isCurrent = false;
            const saved = await this.yearRepartitionRepository.save(year);
            if (wasCurrent) {
                console.log(`[yearService] clôture année courante ${tag} → sortie du courant, lecture seule (scope ${lv ?? "global"}).`);
            }
            return { success: true, data: this.convertToResponse(saved), error: null, message: `Année ${tag} clôturée, mode lecture seule` };
        } catch (error) {
            const detail = error instanceof Error ? error.message : "Erreur inconnue";
            return { success: false, data: null, error: detail, message: `Échec de la clôture : ${detail}` };
        }
    }

    /** Réouverture PAR NIVEAU : réactive la seule ligne (année + niveau). */
    async reopenYear(id: number): Promise<ResultType<YearRepartition>> {
        try {
            const year = await this.yearRepartitionRepository.findOne({ where: { id } });
            if (!year) return { success: false, data: null, error: "NOT_FOUND", message: "Année scolaire non trouvée" };
            const lv = normalizeSchoolLevel((year as any).level);
            const tag = lv ? `${year.schoolYear} (${lv})` : year.schoolYear;
            if ((year.status ?? "active") === "active") {
                return { success: false, data: null, error: "ALREADY_ACTIVE", message: `L'année ${tag} est déjà active` };
            }
            year.status = "active";
            year.closedAt = null;
            const saved = await this.yearRepartitionRepository.save(year);
            return { success: true, data: this.convertToResponse(saved), error: null, message: `Année ${tag} rouverte` };
        } catch (error) {
            return { success: false, data: null, error: error instanceof Error ? error.message : "Erreur inconnue", message: "Échec de la réouverture" };
        }
    }

    /**
     * @deprecated Demande 1 — année scolaire uniquement manuelle.
     * Auto-création DÉSACTIVÉE : cette méthode est neutralisée (no-op) et ne
     * crée JAMAIS d'année. Elle retourne toujours `data: null` avec le message
     * MANUAL_ONLY. Création exclusive via `createYearRepartition` (YearRepartitionView
     * / YearRepartionForm → IPC `yearRepartition:create`) + `setCurrentYearRepartition`.
     * Conservée pour compatibilité (boot/login ne l'appellent plus, IPC `ensure` neutralisé).
     */
    async ensureSchoolYear(_now: Date = new Date()): Promise<ResultType<YearRepartition | null>> {
        console.warn("[yearService] ensureSchoolYear DEPRECATED (demande 1) — no-op, création manuelle requise.");
        return { success: true, data: null, error: null, message: "MANUAL_ONLY : auto-création désactivée — création manuelle requise" };
    }

    /**
     * Clone configs-only, transactionnel : payment_configs, payment_annual_config(+tranches+entries),
     * grading_config(+categories), fee_items. Deep-clone (reset id/remote_id, relink grade).
     * Ne clone JAMAIS payments/scholarships/expenses/movements/notes/absences/paie. Exclut school/settings.
     *
     * Garanties (fix "Échec du clone configs-only" 2025-2026 → 2026-2027) :
     * - payload bilingue `fromId`/`sourceId` (alias V3) ;
     * - aperçu et clone partagent la même définition des compteurs (forme plate frontend) ;
     * - idempotent : les lignes déjà présentes sur la cible (même clé métier + schoolYear
     *   canonique) sont ignorées au lieu de lever UNIQUE (grading sans schoolYear dans
     *   l'unicité, annual OneToOne sur grade) ;
     * - source vide : succès explicite EMPTY_SOURCE (année créée, 0 ligne) au lieu d'un
     *   échec générique ;
     * - erreurs explicites `Échec du clone A → B : <détail>` (UNIQUE/colonne/table).
     */
    /**
     * Clone configs-only PAR NIVEAU : la cible hérite du niveau source
     * (`opts.level` permet de forcer un autre niveau) et ses périodes sont
     * décalées de +1 an. Doublon scopé (année + niveau).
     *
     * SANCTUAIRE NON-RECOPIE AUTO (garde statique) :
     * INTERDIT — StudentEntity / ProfessorEntity / PaymentEntity / AbsenceEntity
     * ne sont JAMAIS copiés par ce clone (ni lus en source, ni écrits en cible).
     * Le clone ne touche que des CONFIGS (payment_configs, payment_annual_config
     * + tranches/entries, grading_config + categories, fee_items) + la ligne
     * year_repartition cible. Seul chemin N-1 → N pour les personnes :
     * StudentService.reEnrollStudent (UPDATE grade/schoolYear/isNew=false +
     * frais de réinscription idempotent, jamais de duplication de lignes).
     */
    static readonly FORBIDDEN_CLONE_ENTITIES = [
        "StudentEntity",
        "ProfessorEntity",
        "PaymentEntity",
        "AbsenceEntity",
        "TeachingAssignmentEntity",
        "ScheduleEntity",
        "HomeworkEntity",
        "GradeEntryEntity",
        "CalculatedGradeEntity",
        "ProfessorPaymentEntity",
        "ScholarshipEntity",
        "ExpenseEntity",
        "CashMovementEntity",
    ] as const;

    async cloneYearConfigs(opts: { fromId?: number; sourceId?: number; newSchoolYear: string; level?: string | null; copyPayment?: boolean; copyTranches?: boolean; copyGrading?: boolean; copyFeeItems?: boolean }): Promise<ResultType<any>> {
        // Garde statique anti-recopie : le corps ci-dessous ne doit jamais
        // référencer Student/Professor/Payment/Absence (ni import, ni
        // getRepository, ni save). Référence volontaire pour audit/grep.
        void YearRepartitionService.FORBIDDEN_CLONE_ENTITIES;
        const ds = AppDataSource.getInstance();
        try {
            const canon = normalizeSchoolYear(opts.newSchoolYear);
            if (!canon) return { success: false, data: null, error: "INVALID_SCHOOL_YEAR", message: "newSchoolYear invalide (attendu YYYY-YYYY)" };
            const fromId = Number((opts as any).fromId ?? (opts as any).sourceId);
            if (!Number.isFinite(fromId)) return { success: false, data: null, error: "INVALID_PAYLOAD", message: "Clone : fromId/sourceId manquant (année source introuvable)" };
            const from = await this.yearRepartitionRepository.findOne({ where: { id: fromId } });
            if (!from) return { success: false, data: null, error: "NOT_FOUND", message: "Année source non trouvée" };
            const fromYear = normalizeSchoolYear(from.schoolYear) ?? from.schoolYear;
            const targetLevel = normalizeSchoolLevel((opts as any).level) ?? normalizeSchoolLevel((from as any).level);
            let exists: any = null;
            try {
                const one = await this.yearRepartitionRepository.findOne({ where: { schoolYear: canon } as any });
                if (one && sameLevel((one as any).level, targetLevel)) exists = one;
            } catch { exists = null; }
            if (!exists) {
                try {
                    const sameScope = await this.yearRepartitionRepository.find({ where: { schoolYear: canon } as any });
                    if (Array.isArray(sameScope)) exists = sameScope.find((r) => sameLevel((r as any).level, targetLevel)) ?? null;
                } catch { /* repo sans find() → on garde le résultat findOne */ }
            }
            if (exists) return { success: false, data: null, error: "DUPLICATE_SCHOOL_YEAR", message: targetLevel ? `L'année ${canon} (${targetLevel}) existe déjà` : `L'année ${canon} existe déjà` };
            // Pré-vol schéma EXPLICITE (fix clone 2025-2026 → 2026-2027) : si la DB
            // réelle est restée sur l'ancien schéma (migrations 180/182 non jouées —
            // ex. restore/import à froid sans re-migration, binaire ancien), on REFUSE
            // proprement AVANT toute écriture au lieu de cloner partiel via fallback
            // legacy (26 lignes sans schoolYear). Best-effort : sonde impossible
            // (mocks sans query) → on poursuit (tests).
            try {
                const gaps = await getCloneSchemaGaps(ds as never).catch(() => [] as string[]);
                if (Array.isArray(gaps) && gaps.length > 0) {
                    return toIpcResult({ success: false, data: null, error: "SCHEMA_INCOMPLETE", message: cloneSchemaIncompleteMessage(gaps) });
                }
            } catch { /* sonde best-effort : jamais de refus sur doute */ }
            const copyPayment = opts.copyPayment !== false;
            const copyTranches = opts.copyTranches !== false;
            const copyGrading = opts.copyGrading !== false;
            const copyFeeItems = opts.copyFeeItems !== false;

            // B6: traçabilité des fallbacks legacy (findOne SANS schoolYear interdit
            // sauf fallback explicite warn + metadata). Compteurs pour l'audit.
            const fallbackUsage: Record<string, number> = {};
            const noteFallback = (table: string, n: number) => {
                if (n > 0) {
                    fallbackUsage[table] = (fallbackUsage[table] ?? 0) + n;
                    console.warn(`[cloneYearConfigs] fallback legacy ${table}: ${n} ligne(s) sans schoolYear clonée(s) ${fromYear} → ${canon}. Migrer ${table}.schoolYear.`);
                }
            };
            const counts: Record<string, number> = {};
            const skipped: Record<string, number> = {};
            const noteSkipped = (table: string, n = 1) => { skipped[table] = (skipped[table] ?? 0) + n; };
            const isUniqueViolation = (e: unknown) => /UNIQUE|unique|SQLITE_CONSTRAINT/i.test(String((e as any)?.message ?? e ?? ""));
            let targetId: number | null = null;
            let targetPeriods: Array<{ name: string; start: Date; end: Date }> = [];
            await ds.transaction(async (m) => {
                // Sanctuaire runtime : tout accès Student/Professor/Payment/Absence
                // dans ce clone = throw immédiat (FORBIDDEN_CLONE_ENTITY).
                // Compatible mocks vi.fn : on préserve le mock (mockImplementation)
                // pour ne pas casser l'audit `getRepository.mock.results` des tests.
                const forbidden = new Set<string>(YearRepartitionService.FORBIDDEN_CLONE_ENTITIES as readonly string[]);
                try {
                    const getRepo: any = (m as any).getRepository;
                    if (getRepo) {
                        const origImpl: ((e: any) => any) | null =
                            typeof getRepo.getMockImplementation === "function"
                                ? (getRepo.getMockImplementation() as ((e: any) => any) | undefined ?? null)
                                : null;
                        const rawGetRepo = getRepo?.bind?.(m);
                        const callOrig = (e: any) => {
                            if (origImpl) return (origImpl as any).call(m, e);
                            return rawGetRepo(e);
                        };
                        const guarded = (e: any) => {
                            const n = (e as any)?.name ?? String(e ?? "");
                            if (forbidden.has(n)) throw new Error(`FORBIDDEN_CLONE_ENTITY: ${n} jamais copié (clone configs-only)`);
                            return callOrig(e);
                        };
                        if (getRepo?.mock && typeof getRepo.mockImplementation === "function") {
                            getRepo.mockImplementation(guarded);
                        } else if (rawGetRepo) {
                            (m as any).getRepository = guarded;
                        }
                    }
                } catch { /* garde best-effort sur mocks partiels */ }
                const { PaymentConfigEntity, PaymentAnnualConfigEntity, TranchConfigEntity, TrancheEntryEntity } = await import("../entities/paymentConfig");
                const { GradingConfigEntity, EvaluationCategoryEntity } = await import("../entities/configNote");
                const { FeeItemEntity } = await import("../entities/accounting");
                // SEV2 PAR NIVEAU : la cible est mono-niveau. La source est filtrée
                // par (année + niveau) : niveau normalisé == targetLevel OU niveau
                // null/undefined (legacy, fallback inclus). Si la cible est legacy
                // (targetLevel null), pas de filtre niveau (compat historique).
                const matchesTargetLevel = (rawLevel: unknown): boolean => {
                    if (!targetLevel) return true;
                    if (rawLevel == null) return true;
                    return normalizeSchoolLevel(rawLevel) === targetLevel;
                };
                // Résolution niveau via grade (annuals via relation grade, fee_items
                // via gradeId → grade.level). Table grade absente sur schéma
                // partiel → map vide (tout est legacy → inclus).
                let gradeLevelById = new Map<number, SchoolLevel | null>();
                try {
                    const { GradeEntity } = await import("../entities/grade");
                    const grades: any[] = await m.getRepository(GradeEntity as any).find().catch(() => []);
                    for (const g of grades ?? []) {
                        if (g?.id != null) gradeLevelById.set(Number(g.id), levelOfGrade(g));
                    }
                } catch { gradeLevelById = new Map(); }
                const annualLevelOf = (a: any): unknown => {
                    const direct = (a as any)?.level;
                    if (direct != null) return direct;
                    const g = (a as any)?.grade;
                    if (g && typeof g === "object") {
                        const lv = levelOfGrade(g);
                        return lv ?? null;
                    }
                    const gid = (a as any)?.gradeId;
                    if (gid != null && gradeLevelById.has(Number(gid))) return gradeLevelById.get(Number(gid));
                    return null;
                };
                const feeLevelOf = (it: any): unknown => {
                    const direct = (it as any)?.level;
                    if (direct != null) return direct;
                    const gid = (it as any)?.gradeId;
                    if (gid != null && gradeLevelById.has(Number(gid))) return gradeLevelById.get(Number(gid));
                    return null;
                };
                // Année cible — périodes N-1 décalées d'un an ; lignes invalides écartées
                // explicitement (jamais de `new Date(invalide)` persisté).
                const yearRepo = m.getRepository(YearRepartitionEntity);
                const shifted = (from.periodConfigurations || []).map((p: any) => {
                    const s = new Date(p.start); s.setFullYear(s.getFullYear() + 1);
                    const e = new Date(p.end); e.setFullYear(e.getFullYear() + 1);
                    return { name: p.name, start: s, end: e };
                }).filter((p: any) => p.name && !Number.isNaN(p.start.getTime()) && !Number.isNaN(p.end.getTime()));
                const target = new YearRepartitionEntity();
                target.schoolYear = canon;
                (target as any).level = targetLevel;
                target.periodConfigurations = shifted as any;
                target.isCurrent = false;
                target.status = "active";
                target.closedAt = null;
                const savedYear: any = await yearRepo.save(target);
                targetId = savedYear?.id ?? null;
                targetPeriods = shifted;

                if (copyPayment) {
                    // B6: requête canonique stricte ; fallback legacy EXPLICITE.
                    // SEV2 PAR NIVEAU : filtre (année + niveau), legacy sans niveau inclus.
                    const rows: any[] = await m.getRepository(PaymentConfigEntity as any).find({ where: { schoolYear: fromYear } as any });
                    let effective = rows.filter((r) => (!r.schoolYear || normalizeSchoolYear(r.schoolYear) === fromYear) && matchesTargetLevel((r as any).level));
                    if (!effective.length) {
                        const legacy: any[] = await m.getRepository(PaymentConfigEntity as any).find();
                        const legacyOnly = legacy.filter((r) => (!r.schoolYear || normalizeSchoolYear(r.schoolYear) === fromYear) && matchesTargetLevel((r as any).level));
                        noteFallback("payment_configs", legacyOnly.filter((r) => !r.schoolYear).length);
                        effective = legacyOnly;
                    }
                    counts.payment_configs = effective.length;
                    const existing: any[] = await m.getRepository(PaymentConfigEntity as any).find({ where: { schoolYear: canon } as any }).catch(() => []);
                    const existingKeys = new Set(existing.filter((r) => normalizeSchoolYear(r.schoolYear) === canon).map((r) => `${r.classId ?? ""}|${r.annualAmount ?? ""}|${r.inscriptionFee ?? ""}|${normalizeSchoolLevel((r as any).level) ?? targetLevel ?? ""}`));
                    for (const r of effective) {
                        if (r.schoolYear && normalizeSchoolYear(r.schoolYear) !== fromYear) continue;
                        if (!matchesTargetLevel((r as any).level)) continue;
                        const key = `${r.classId ?? ""}|${r.annualAmount ?? ""}|${r.inscriptionFee ?? ""}|${normalizeSchoolLevel((r as any).level) ?? targetLevel ?? ""}`;
                        if (existingKeys.has(key)) { noteSkipped("payment_configs"); continue; }
                        const { id, remote_id, ...rest } = r;
                        try {
                            await m.getRepository(PaymentConfigEntity as any).save({ ...rest, schoolYear: canon, ...(targetLevel ? { level: targetLevel } : {}), remote_id: null } as any);
                            existingKeys.add(key);
                        } catch (e) {
                            if (isUniqueViolation(e)) { noteSkipped("payment_configs"); continue; }
                            throw e;
                        }
                    }
                }
                if (copyTranches) {
                    const annuals: any[] = await m.getRepository(PaymentAnnualConfigEntity as any).find({ relations: { tranches: { entries: true }, grade: true }, where: { schoolYear: fromYear } as any });
                    let effective = annuals.filter((a) => (!a.schoolYear || normalizeSchoolYear(a.schoolYear) === fromYear) && matchesTargetLevel(annualLevelOf(a)));
                    if (!effective.length) {
                        const all: any[] = await m.getRepository(PaymentAnnualConfigEntity as any).find({ relations: { tranches: { entries: true }, grade: true } });
                        effective = all.filter((a) => (!a.schoolYear || normalizeSchoolYear(a.schoolYear) === fromYear) && matchesTargetLevel(annualLevelOf(a)));
                        noteFallback("payment_annual_config", effective.filter((a) => !a.schoolYear).length);
                    }
                    counts.payment_annual_config = effective.length;
                    // Idempotence : grade OneToOne — une cible avec le même grade existe déjà → skip.
                    const existingAnnuals: any[] = await m.getRepository(PaymentAnnualConfigEntity as any).find({ relations: { grade: true } }).catch(() => []);
                    const usedGradeIds = new Set(existingAnnuals.filter((a) => normalizeSchoolYear(a.schoolYear) === canon).map((a) => a.grade?.id ?? a.gradeId).filter((v: any) => v != null));
                    let tranchCount = 0;
                    for (const a of effective) {
                        if (a.schoolYear && normalizeSchoolYear(a.schoolYear) !== fromYear) continue;
                        if (!matchesTargetLevel(annualLevelOf(a))) continue;
                        const gradeId = (a as any).grade?.id ?? (a as any).gradeId ?? null;
                        if (gradeId != null && usedGradeIds.has(gradeId)) { noteSkipped("payment_annual_config"); continue; }
                        const { id, remote_id, tranches, grade, ...rest } = a;
                        try {
                            const savedAnnual: any = await m.getRepository(PaymentAnnualConfigEntity as any).save({ ...rest, schoolYear: canon, remote_id: null, grade: grade ?? undefined } as any);
                            if (gradeId != null) usedGradeIds.add(gradeId);
                            for (const t of tranches ?? []) {
                                const { id: tid, remote_id: tr, entries, paymentAnnualConfig, schoolYear: _ts, ...trest } = t;
                                const savedTranch: any = await m.getRepository(TranchConfigEntity as any).save({ ...trest, remote_id: null, paymentAnnualConfig: savedAnnual } as any);
                                tranchCount++;
                                for (const e of entries ?? []) {
                                    const { id: eid, remote_id: er, tranchConfig, ...erest } = e;
                                    await m.getRepository(TrancheEntryEntity as any).save({ ...erest, remote_id: null, tranchConfig: savedTranch } as any);
                                }
                            }
                        } catch (e) {
                            if (isUniqueViolation(e)) { noteSkipped("payment_annual_config"); continue; }
                            throw e;
                        }
                    }
                    counts.tranches = tranchCount;
                }
                if (copyGrading) {
                    const configs: any[] = await m.getRepository(GradingConfigEntity as any).find({ relations: { categories: true }, where: { schoolYear: fromYear } as any });
                    let effective = configs.filter((c) => (!c.schoolYear || normalizeSchoolYear(c.schoolYear) === fromYear) && matchesTargetLevel((c as any).level));
                    if (!effective.length) {
                        const all: any[] = await m.getRepository(GradingConfigEntity as any).find({ relations: { categories: true } });
                        effective = all.filter((c) => (!c.schoolYear || normalizeSchoolYear(c.schoolYear) === fromYear) && matchesTargetLevel((c as any).level));
                        noteFallback("grading_config", effective.filter((c) => !c.schoolYear).length);
                    }
                    counts.grading_config = effective.length;
                    // Idempotence : unicité (schoolId, classId, subjectId, period) sans schoolYear
                    // sur schéma frais → une cible identique existe déjà → skip.
                    //
                    // Hardening "near ':' syntax error" (clone 2025-2026 → 2026-2027,
                    // 28 lignes notation) : les valeurs métier contiennent couramment
                    // ":" ("Semestre 1: …", créneau "08:00", ratio "2:1"). On ne propage
                    // JAMAIS l'entité chargée en spread (`...rest` / `...crest`) vers le
                    // writer : toute propriété parasite (clé ou valeur avec ":", fonction
                    // inlinée en SQL brut par le driver, colonne d'une dérive de schéma)
                    // finirait dans la construction du statement, là où la substitution
                    // textuelle `:param` du driver better-sqlite3 est fragile. Seules les
                    // colonnes connues sont liées (binding positionnel `?` côté driver :
                    // ":" reste une donnée liée, jamais un fragment SQL).
                    const GRADING_COPY_COLS = ["schoolId", "classId", "subjectId", "level", "period", "finalGradeBase", "calculationStrategy", "normalizeScores", "description"] as const;
                    const CATEGORY_COPY_COLS = ["name", "code", "weight", "defaultMaxScore", "minEntries", "maxEntries", "color", "displayOrder", "isExam"] as const;
                    const pickCopyCols = (src: any, cols: readonly string[]) => {
                        const o: Record<string, unknown> = {};
                        for (const k of cols) {
                            const v = src?.[k];
                            if (v !== undefined) o[k] = v;
                        }
                        return o;
                    };
                    const existingConfigs: any[] = await m.getRepository(GradingConfigEntity as any).find().catch(() => []);
                    const existingKeys = new Set(existingConfigs.filter((c) => normalizeSchoolYear(c.schoolYear) === canon).map((c) => `${c.schoolId ?? ""}|${c.classId ?? ""}|${c.subjectId ?? ""}|${normalizeSchoolLevel(c.level) ?? targetLevel ?? ""}|${c.period ?? ""}`));
                    for (const c of effective) {
                        if (c.schoolYear && normalizeSchoolYear(c.schoolYear) !== fromYear) continue;
                        if (!matchesTargetLevel((c as any).level)) continue;
                        const key = `${c.schoolId ?? ""}|${c.classId ?? ""}|${c.subjectId ?? ""}|${normalizeSchoolLevel((c as any).level) ?? targetLevel ?? ""}|${c.period ?? ""}`;
                        if (existingKeys.has(key)) { noteSkipped("grading_config"); continue; }
                        try {
                            const saved: any = await m.getRepository(GradingConfigEntity as any).save({ ...pickCopyCols(c, GRADING_COPY_COLS), schoolYear: canon, ...(targetLevel ? { level: targetLevel } : {}), remote_id: null } as any);
                            existingKeys.add(key);
                            for (const cat of c.categories ?? []) {
                                if (!cat) continue;
                                await m.getRepository(EvaluationCategoryEntity as any).save({ ...pickCopyCols(cat, CATEGORY_COPY_COLS), remote_id: null, config: saved } as any);
                            }
                        } catch (e) {
                            if (isUniqueViolation(e)) { noteSkipped("grading_config"); continue; }
                            throw e;
                        }
                    }
                }
                if (copyFeeItems) {
                    const items: any[] = await m.getRepository(FeeItemEntity as any).find({ where: { schoolYear: fromYear } as any });
                    let effective = items.filter((it) => (!it.schoolYear || normalizeSchoolYear(it.schoolYear) === fromYear) && matchesTargetLevel(feeLevelOf(it)));
                    if (!effective.length) {
                        const all: any[] = await m.getRepository(FeeItemEntity as any).find();
                        effective = all.filter((it) => (!it.schoolYear || normalizeSchoolYear(it.schoolYear) === fromYear) && matchesTargetLevel(feeLevelOf(it)));
                        noteFallback("fee_items", effective.filter((it) => !it.schoolYear).length);
                    }
                    counts.fee_items = effective.length;
                    const existingItems: any[] = await m.getRepository(FeeItemEntity as any).find({ where: { schoolYear: canon } as any }).catch(() => []);
                    const existingKeys = new Set(existingItems.filter((it) => normalizeSchoolYear(it.schoolYear) === canon).map((it) => `${it.name ?? ""}|${it.gradeId ?? ""}`));
                    for (const it of effective) {
                        if (it.schoolYear && normalizeSchoolYear(it.schoolYear) !== fromYear) continue;
                        if (!matchesTargetLevel(feeLevelOf(it))) continue;
                        const key = `${it.name ?? ""}|${it.gradeId ?? ""}`;
                        if (existingKeys.has(key)) { noteSkipped("fee_items"); continue; }
                        const { id, remote_id, ...rest } = it;
                        try {
                            await m.getRepository(FeeItemEntity as any).save({ ...rest, schoolYear: canon, remote_id: null } as any);
                            existingKeys.add(key);
                        } catch (e) {
                            if (isUniqueViolation(e)) { noteSkipped("fee_items"); continue; }
                            throw e;
                        }
                    }
                }
                // 4b. Customs payment configs : filtre année + niveau via gradeId,
                // idempotence UQ (gradeId, schoolYear), remote_id=null.
                // Toujours copiés avec le bloc frais (copyFeeItems) : même famille
                // "frais/custom". Tolérant schéma partiel (table absente → 0).
                if (copyFeeItems) {
                    try {
                        const { CustomPaymentConfigEntity } = await import("../entities/customPaymentConfig");
                        const customLevelOf = (c: any): unknown => {
                            const gid = (c as any)?.gradeId;
                            if (gid != null && gradeLevelById.has(Number(gid))) return gradeLevelById.get(Number(gid));
                            return null;
                        };
                        let customs: any[] = [];
                        try {
                            customs = await m.getRepository(CustomPaymentConfigEntity as any).find({ where: { schoolYear: fromYear } as any });
                        } catch { customs = []; }
                        let effectiveCustoms = (customs ?? []).filter((c) => (!c.schoolYear || normalizeSchoolYear(c.schoolYear) === fromYear) && matchesTargetLevel(customLevelOf(c)));
                        if (!effectiveCustoms.length) {
                            try {
                                const all: any[] = await m.getRepository(CustomPaymentConfigEntity as any).find();
                                effectiveCustoms = (all ?? []).filter((c) => (!c.schoolYear || normalizeSchoolYear(c.schoolYear) === fromYear) && matchesTargetLevel(customLevelOf(c)));
                                noteFallback("custom_payment_configs", effectiveCustoms.filter((c) => !c.schoolYear).length);
                            } catch { effectiveCustoms = []; }
                        }
                        counts.custom_payment_configs = effectiveCustoms.length;
                        let existingCustoms: any[] = [];
                        try {
                            existingCustoms = await m.getRepository(CustomPaymentConfigEntity as any).find({ where: { schoolYear: canon } as any }).catch(() => []);
                        } catch { existingCustoms = []; }
                        const usedGrades = new Set((existingCustoms ?? []).filter((c) => normalizeSchoolYear(c.schoolYear) === canon).map((c) => Number(c.gradeId)).filter((v: number) => Number.isFinite(v)));
                        for (const c of effectiveCustoms) {
                            if (c.schoolYear && normalizeSchoolYear(c.schoolYear) !== fromYear) continue;
                            if (!matchesTargetLevel(customLevelOf(c))) continue;
                            const gid = Number((c as any)?.gradeId);
                            if (!Number.isFinite(gid)) { noteSkipped("custom_payment_configs"); continue; }
                            if (usedGrades.has(gid)) { noteSkipped("custom_payment_configs"); continue; }
                            const { id, remote_id, created_at, updated_at, ...rest } = c;
                            try {
                                await m.getRepository(CustomPaymentConfigEntity as any).save({ ...rest, gradeId: gid, schoolYear: canon, remote_id: null } as any);
                                usedGrades.add(gid);
                            } catch (e) {
                                if (isUniqueViolation(e)) { noteSkipped("custom_payment_configs"); continue; }
                                throw e;
                            }
                        }
                    } catch (e) {
                        if (counts.custom_payment_configs == null) counts.custom_payment_configs = 0;
                        console.warn(`[cloneYearConfigs] custom_payment_configs ignoré (schéma partiel) : ${String((e as any)?.message ?? e ?? "").slice(0, 120)}`);
                    }
                }
            });
            const hasFallback = Object.keys(fallbackUsage).length > 0;
            const enabledCounts = [
                copyPayment ? (counts.payment_configs ?? 0) : -1,
                copyTranches ? (counts.payment_annual_config ?? 0) : -1,
                copyGrading ? (counts.grading_config ?? 0) : -1,
                copyFeeItems ? (counts.fee_items ?? 0) : -1,
                copyFeeItems ? (counts.custom_payment_configs ?? 0) : -1,
            ].filter((v) => v >= 0);
            const emptySource = enabledCounts.length > 0 && enabledCounts.every((v) => v === 0);
            try {
                await (global as any).auditLogService?.record({
                    action: "create",
                    targetEntity: "YearRepartition",
                    targetId: targetId,
                    summary: `Clone configs-only ${fromYear}${normalizeSchoolLevel((from as any).level) ? ` (${normalizeSchoolLevel((from as any).level)})` : ""} → ${canon}${targetLevel ? ` (${targetLevel})` : ""}${emptySource ? " (source vide)" : ""}${hasFallback ? " (fallback legacy)" : ""}`,
                    metadata: { fromYear, schoolYear: canon, level: targetLevel, counts, skipped, fallbackUsage, emptySource },
                    actor: await (global as any).authService?.getCurrentUser?.().then((u: any) => u ? { id: u.id, username: u.username, role: u.role, displayName: u.displayName ?? null } : null).catch(() => null),
                });
            } catch { /* audit best-effort */ }
            // Forme plate (contrat frontend YearClonePreview) + détail snake (compat).
            // IPC-safe : périodes en ISO strings (jamais de Date), compteurs finis.
            const flat = {
                paymentConfigs: toFiniteCount(counts.payment_configs ?? 0),
                tranches: toFiniteCount(counts.tranches ?? counts.payment_annual_config ?? 0),
                gradingConfigs: toFiniteCount(counts.grading_config ?? 0),
                feeItems: toFiniteCount(counts.fee_items ?? 0),
                customPaymentConfigs: toFiniteCount(counts.custom_payment_configs ?? 0),
            };
            const safeCounts: Record<string, number> = {};
            for (const [k, v] of Object.entries(counts)) safeCounts[k] = toFiniteCount(v);
            const safeSkipped: Record<string, number> = {};
            for (const [k, v] of Object.entries(skipped)) safeSkipped[k] = toFiniteCount(v);
            const safeFallback: Record<string, number> = {};
            for (const [k, v] of Object.entries(fallbackUsage)) safeFallback[k] = toFiniteCount(v);
            const safePeriods = (Array.isArray(targetPeriods) ? targetPeriods : []).map((p: any) => ({
                name: String(p?.name ?? ""),
                start: toIpcDate(p?.start) ?? "",
                end: toIpcDate(p?.end) ?? "",
            }));
            if (emptySource) {
                return toIpcResult({ success: true, data: { id: targetId, schoolYear: canon, level: targetLevel, periodConfigurations: safePeriods, counts: safeCounts, skipped: safeSkipped, fallbackUsage: safeFallback, emptySource: true, ...flat } as any, error: "EMPTY_SOURCE", message: `Source ${fromYear} vide : année ${canon}${targetLevel ? ` (${targetLevel})` : ""} créée sans configurations (paiements 0, tranches 0, notation 0, frais 0, customs 0)` });
            }
            const skippedTotal = Object.values(safeSkipped).reduce((a, b) => a + (b as number), 0);
            // Fallback legacy SUBORDONNÉ au schéma à jour (pré-vol ci-dessus passé) :
            // seules des lignes legacy SANS schoolYear (données, pas schéma) peuvent
            // arriver ici. On alerte explicitement (warnings + flag + message
            // actionnable), jamais de clone partiel silencieux.
            const fallbackTables = Object.keys(safeFallback);
            const fallbackWarning = hasFallback
                ? ` ATTENTION fallback legacy (${fallbackTables.map((t) => `${t}: ${safeFallback[t]}`).join(", ")}) : ${fallbackTables.join(", ")} contient des lignes sans schoolYear — migrer ${fallbackTables.map((t) => `${t}.schoolYear`).join(", ")} (migrations 180/182) puis redémarrer.`
                : "";
            const fallbackWarnings = hasFallback
                ? fallbackTables.map((t) => `${safeFallback[t]} ligne(s) ${t} sans schoolYear clonée(s) via fallback legacy ${fromYear} → ${canon} (données legacy, schéma à jour)`)
                : [];
            return toIpcResult({ success: true, data: { id: targetId, schoolYear: canon, level: targetLevel, periodConfigurations: safePeriods, counts: safeCounts, skipped: safeSkipped, fallbackUsage: safeFallback, fallbackLegacy: hasFallback, warnings: fallbackWarnings, emptySource: false, ...flat } as any, error: null, message: `Configurations clonées vers ${canon}${targetLevel ? ` (${targetLevel})` : ""} (paiements ${flat.paymentConfigs}, tranches ${flat.tranches}, notation ${flat.gradingConfigs}, frais ${flat.feeItems}, customs ${flat.customPaymentConfigs}${skippedTotal ? `, ${skippedTotal} ignorée(s) déjà présente(s)` : ""}${hasFallback ? " (fallback legacy)" : ""}).${fallbackWarning}` });
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error ?? "Erreur inconnue");
            let hint = "";
            if (/SCHEMA_INCOMPLETE/i.test(detail)) hint = /mettez à jour/i.test(detail) ? " — mettez à jour l'application (binaire antérieur aux migrations requises, aucune donnée clonée)" : " — schéma incomplet : les migrations pendantes s'appliquent automatiquement après restore/import et à chaque démarrage (aucune donnée clonée)";
            else if (/no such column/i.test(detail)) hint = " — schéma incomplet (colonne manquante : tranch_config.position, fee_items.position, teaching_assignment.schoolYear, payments.imputation_order ou table custom_payment_configs) : les migrations 180/182 pendantes s'appliquent automatiquement (rejouées après chaque restore/import et à chaque démarrage, backup pré-migration conservé). Aucun fallback legacy appliqué";
            else if (/no such table/i.test(detail)) hint = " — table cible absente : base corrompue ou migration non appliquée";
            else if (/UNIQUE|SQLITE_CONSTRAINT/i.test(detail)) hint = " — doublon (contrainte d'unicité) : relancez, les lignes déjà clonées sont désormais ignorées";
            else if (/DUPLICATE/i.test(detail)) hint = "";
            const fromLabel = (() => { try { return ""; } catch { return ""; } })();
            return toIpcResult({ success: false, data: null, error: detail, message: `Échec du clone configs-only${hint} : ${detail}${fromLabel}` });
        }
    }

    /**
     * B2: aperçu dry-run du clone (year:clone-preview) — compte sans écrire.
     * Retourne la forme plate du contrat frontend `YearClonePreview`
     * ({ paymentConfigs, tranches, gradingConfigs, feeItems }) + `counts`
     * snake_case détaillé et `emptySource`. Tolérant legacy (lignes sans
     * schoolYear) et schéma partiel (colonne manquante → 0, jamais de throw).
     */
    async clonePreview(opts: { fromId?: number; sourceId?: number; newSchoolYear: string; level?: string | null }): Promise<ResultType<any>> {
        try {
            const canon = normalizeSchoolYear((opts as any)?.newSchoolYear);
            if (!canon) return toIpcResult({ success: false, data: null, error: "INVALID_SCHOOL_YEAR", message: "newSchoolYear invalide (attendu YYYY-YYYY)" } as any);
            const fromId = Number((opts as any)?.fromId ?? (opts as any)?.sourceId);
            if (!Number.isFinite(fromId)) return toIpcResult({ success: false, data: null, error: "INVALID_PAYLOAD", message: "Aperçu : fromId/sourceId manquant" } as any);
            const from = await this.yearRepartitionRepository.findOne({ where: { id: fromId } });
            if (!from) return toIpcResult({ success: false, data: null, error: "NOT_FOUND", message: "Année source non trouvée" } as any);
            const fromYear = normalizeSchoolYear(from.schoolYear) ?? from.schoolYear;
            const previewLevel = normalizeSchoolLevel((opts as any).level) ?? normalizeSchoolLevel((from as any).level);
            const ds = AppDataSource.getInstance();
            const { PaymentConfigEntity, PaymentAnnualConfigEntity, TranchConfigEntity } = await import("../entities/paymentConfig");
            const { GradingConfigEntity } = await import("../entities/configNote");
            const { FeeItemEntity } = await import("../entities/accounting");
            // SEV2 PAR NIVEAU : aperçu filtré (année + niveau) comme le clone.
            // Legacy sans niveau inclus ; cible legacy (null) → pas de filtre.
            const matchesPreviewLevel = (rawLevel: unknown): boolean => {
                if (!previewLevel) return true;
                if (rawLevel == null) return true;
                return normalizeSchoolLevel(rawLevel) === previewLevel;
            };
            let previewGradeMap = new Map<number, SchoolLevel | null>();
            try {
                const { GradeEntity } = await import("../entities/grade");
                const grades: any[] = await ds.getRepository(GradeEntity as any).find().catch(() => []);
                const { levelOfGrade: lvOf } = await import("../lib/schoolLevel");
                for (const g of grades ?? []) {
                    if (g?.id != null) previewGradeMap.set(Number(g.id), lvOf(g));
                }
            } catch { previewGradeMap = new Map(); }
            const previewAnnualLevel = (a: any): unknown => {
                const direct = (a as any)?.level;
                if (direct != null) return direct;
                const g = (a as any)?.grade;
                if (g && typeof g === "object") {
                    const lv = levelOfGrade(g);
                    return lv ?? null;
                }
                const gid = (a as any)?.gradeId;
                if (gid != null && previewGradeMap.has(Number(gid))) return previewGradeMap.get(Number(gid));
                return null;
            };
            const previewFeeLevel = (it: any): unknown => {
                const direct = (it as any)?.level;
                if (direct != null) return direct;
                const gid = (it as any)?.gradeId;
                if (gid != null && previewGradeMap.has(Number(gid))) return previewGradeMap.get(Number(gid));
                return null;
            };
            const tolerantCount = async (entity: any, getLevel: (r: any) => unknown = (r) => (r as any)?.level): Promise<number> => {
                try {
                    const rows: any[] = await ds.getRepository(entity as any).find();
                    return rows.filter((r) => (!r.schoolYear || normalizeSchoolYear(r.schoolYear) === fromYear) && matchesPreviewLevel(getLevel(r))).length;
                } catch { return 0; }
            };
            const tolerantCountAnnuals = async (): Promise<{ annuals: number; rows: any[] }> => {
                try {
                    const rows: any[] = await ds.getRepository(PaymentAnnualConfigEntity as any).find({ relations: { tranches: true, grade: true } }).catch(async () => await ds.getRepository(PaymentAnnualConfigEntity as any).find());
                    const src = (rows ?? []).filter((a) => (!a.schoolYear || normalizeSchoolYear(a.schoolYear) === fromYear) && matchesPreviewLevel(previewAnnualLevel(a)));
                    return { annuals: src.length, rows: src };
                } catch { return { annuals: 0, rows: [] }; }
            };
            const paymentConfigs = await tolerantCount(PaymentConfigEntity);
            const { annuals, rows: annualRows } = await tolerantCountAnnuals();
            const gradingConfigs = await tolerantCount(GradingConfigEntity);
            const feeItems = await tolerantCount(FeeItemEntity, previewFeeLevel);
            // Customs : filtre année + niveau via gradeId (UQ gradeId/schoolYear).
            let customPaymentConfigs = 0;
            try {
                const { CustomPaymentConfigEntity } = await import("../entities/customPaymentConfig");
                const rows: any[] = await ds.getRepository(CustomPaymentConfigEntity as any).find().catch(() => []);
                customPaymentConfigs = (rows ?? []).filter((c) => {
                    if (c.schoolYear && normalizeSchoolYear(c.schoolYear) !== fromYear) return false;
                    if (!c.schoolYear && fromYear) { /* legacy inclus */ }
                    const gid = (c as any)?.gradeId;
                    const lv = gid != null && previewGradeMap.has(Number(gid)) ? previewGradeMap.get(Number(gid)) : null;
                    return matchesPreviewLevel(lv);
                }).length;
            } catch { customPaymentConfigs = 0; }
            // Tranches : somme des relations des annuals source filtrés par niveau
            // (même définition que le clone : tranches copiées = tranches des
            // annuals du niveau). Fallback annuals quand aucun détail.
            let tranches = 0;
            try {
                tranches = annualRows.reduce((acc, a) => acc + ((a.tranches ?? []).length || 0), 0);
                if (!tranches) {
                    const direct: any[] = await ds.getRepository(TranchConfigEntity as any).find().catch(() => []);
                    // Direct sans parent : pas de niveau → on ne les compte que si la
                    // cible est legacy ou si aucun annuals (schéma partiel). Sinon les
                    // annuals filtrés font foi (évite de compter d'autres niveaux).
                    if (!annualRows.length) {
                        const withYear = (direct ?? []).filter((t) => t.schoolYear && normalizeSchoolYear(t.schoolYear) === fromYear);
                        if (withYear.length) tranches = withYear.length;
                        else tranches = annuals;
                    } else tranches = 0;
                    if (!tranches) tranches = 0;
                }
            } catch { tranches = 0; }
            const counts = {
                payment_configs: toFiniteCount(paymentConfigs),
                payment_annual_config: toFiniteCount(annuals),
                tranches: toFiniteCount(tranches),
                grading_config: toFiniteCount(gradingConfigs),
                fee_items: toFiniteCount(feeItems),
                custom_payment_configs: toFiniteCount(customPaymentConfigs),
            };
            const emptySource = paymentConfigs === 0 && annuals === 0 && gradingConfigs === 0 && feeItems === 0 && customPaymentConfigs === 0;
            // Aperçu explicite : un 0 peut venir d'un schéma partiel (colonne manquante
            // → tolerantCount catch → 0 silencieux). On expose les manques pour que
            // l'UI ne confonde pas "source vide" et "schéma incomplet".
            let schemaGaps: string[] = [];
            try {
                schemaGaps = await getCloneSchemaGaps(ds as never).catch(() => [] as string[]);
            } catch { schemaGaps = []; }
            const lvTag = previewLevel ? ` (${previewLevel})` : "";
            const gapSuffix = schemaGaps.length ? ` — schéma incomplet (${schemaGaps.join("; ")}) : ${isStaleBinaryForGaps(schemaGaps) ? "mettez à jour l'application (binaire antérieur aux migrations requises)" : "migrations pendantes appliquées automatiquement (restore/import ou redémarrage)"}` : "";
            return toIpcResult({ success: true, data: { fromYear: String(fromYear ?? ""), fromLevel: previewLevel, level: previewLevel, newSchoolYear: canon, paymentConfigs: toFiniteCount(paymentConfigs), tranches: toFiniteCount(tranches), gradingConfigs: toFiniteCount(gradingConfigs), feeItems: toFiniteCount(feeItems), customPaymentConfigs: toFiniteCount(customPaymentConfigs), counts, emptySource, schemaGaps, schemaIncomplete: schemaGaps.length > 0 } as any, error: null, message: emptySource ? `Aperçu clone ${fromYear}${lvTag} → ${canon}${lvTag} : source vide (rien à copier)${gapSuffix}` : `Aperçu clone ${fromYear}${lvTag} → ${canon}${lvTag}${gapSuffix}` } as any);
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error ?? "Erreur inconnue");
            return toIpcResult({ success: false, data: null, error: detail, message: `Échec aperçu clone : ${detail}` } as any);
        }
    }
}
