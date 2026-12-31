import { Repository, Between, In } from 'typeorm';
import { PaymentEntity } from '../entities/payment';
import { PaymentAnnualConfigEntity, PaymentConfigEntity, TranchConfigEntity, TrancheEntryEntity } from '../entities/paymentConfig';
import { CustomPaymentConfigEntity } from '../entities/customPaymentConfig';
import { AppDataSource } from '../../data-source';
import { StudentEntity } from '../entities/students';
import { ProfessorEntity } from '../entities/professor';
import { ProfessorPaymentEntity } from '../entities/professorPayment';
import { ScholarshipEntity } from '../entities/scholarship';
import { CashMovementEntity, ReceiptCounterEntity } from '../entities/accounting';
import { IPaymentData, IPaymentConfigData, IProfessorPaymentData, IPaymentServiceResponse, IPaymentServiceParams, IPaymentAnnualConfigData } from '../types/payment';

import { ResultType as CentralResultType } from "#electron/command";
export type ResultType<T = any> = CentralResultType<T>;

// Interface pour les données de paiement d'un étudiant
export interface StudentPaymentResponse {
    payments: PaymentEntity[];
    baseAmount: number;
    scholarshipPercentage: number;
    scholarshipAmount: number;
    adjustedAmount: number;
}

/** Ligne de mensualité — forme contractuelle avec MensualityView.vue ({mois, eleve, montant, statut}). */
export interface MensualiteRow {
    /** Mois calendaire au format 'YYYY-MM'. */
    mois: string;
    /** Nom d'affichage de l'élève ('Prénom Nom', repli matricule). */
    eleve: string;
    /** Échéance mensuelle due (part annuelle/12 si config, sinon somme versée). */
    montant: number;
    statut: 'payé' | 'partiel' | 'impayé';
}

// Créer un type pour les données de paiement
type PaymentCreateData = Omit<PaymentEntity, 'id'> & {
    scholarshipPercentage?: number;
    scholarshipAmount?: number;
    adjustedAmount?: number;
    baseAmount?: number;
};

export class PaymentService {
    private paymentRepository: Repository<PaymentEntity>;
    private configRepository: Repository<PaymentConfigEntity>;
    private studentRepository: Repository<StudentEntity>;
    private professorRepository: Repository<ProfessorEntity>;
    private professorPaymentRepository: Repository<ProfessorPaymentEntity>;
    private scholarshipRepository: Repository<ScholarshipEntity>;
    private annualConfigRepository: Repository<PaymentAnnualConfigEntity>;
    private tranchConfigRepository: Repository<TranchConfigEntity>;
    private tranchEntryRepository: Repository<TrancheEntryEntity>;
    private customConfigRepository: Repository<CustomPaymentConfigEntity>;
    private initialized: boolean = false;

    /** Ordres d'imputation reconnus (tag legacy + colonne imputation_order). */
    private static readonly IMPUTATION_ORDERS = ["FIRST_FIRST", "LAST_FIRST", "LAST2_THEN_FIRST", "LAST3_THEN_FIRST"] as const;

    private static extractImputationOrder(value: unknown): string | null {
        const m = /\[Imputation:(FIRST_FIRST|LAST_FIRST|LAST2_THEN_FIRST|LAST3_THEN_FIRST)\]/.exec(String(value ?? ""));
        if (m) return m[1];
        const raw = String(value ?? "").trim();
        return (PaymentService.IMPUTATION_ORDERS as readonly string[]).includes(raw) ? raw : null;
    }

    constructor() {
        this.paymentRepository = AppDataSource.getInstance().getRepository(PaymentEntity);
        this.configRepository = AppDataSource.getInstance().getRepository(PaymentConfigEntity);
        this.studentRepository = AppDataSource.getInstance().getRepository(StudentEntity);
        this.professorRepository = AppDataSource.getInstance().getRepository(ProfessorEntity);
        this.professorPaymentRepository = AppDataSource.getInstance().getRepository(ProfessorPaymentEntity);
        this.scholarshipRepository = AppDataSource.getInstance().getRepository(ScholarshipEntity);
        this.annualConfigRepository = AppDataSource.getInstance().getRepository(PaymentAnnualConfigEntity);
        this.tranchConfigRepository = AppDataSource.getInstance().getRepository(TranchConfigEntity);
        this.tranchEntryRepository = AppDataSource.getInstance().getRepository(TrancheEntryEntity);
        this.customConfigRepository = AppDataSource.getInstance().getRepository(CustomPaymentConfigEntity);
    }

    private async ensureRepositoriesInitialized(): Promise<void> {
        if (!this.initialized) {
            const dataSource = AppDataSource.getInstance();
            if (!dataSource.isInitialized) {
                await AppDataSource.initialize(false);
            }
            this.paymentRepository = dataSource.getRepository(PaymentEntity);
            this.configRepository = dataSource.getRepository(PaymentConfigEntity);
            this.studentRepository = dataSource.getRepository(StudentEntity);
            this.professorRepository = dataSource.getRepository(ProfessorEntity);
            this.professorPaymentRepository = dataSource.getRepository(ProfessorPaymentEntity);
            this.scholarshipRepository = dataSource.getRepository(ScholarshipEntity);
            this.annualConfigRepository = dataSource.getRepository(PaymentAnnualConfigEntity);
            this.tranchConfigRepository = dataSource.getRepository(TranchConfigEntity);
            this.tranchEntryRepository = dataSource.getRepository(TrancheEntryEntity);
            this.customConfigRepository = dataSource.getRepository(CustomPaymentConfigEntity);
            this.initialized = true;
        }
    }

    /** UUID v4/v1 générique — clé d'idempotence par cycle (must-fix vétéran). */
    private isUuidKey(v: unknown): v is string {
        return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.trim());
    }

    async savePaymentAnnualConfig(configData: IPaymentAnnualConfigData){
        return await AppDataSource.getInstance().transaction(async (entityManager) => {
            try {
                const newConfig = entityManager.create(PaymentAnnualConfigEntity, {
                    id: configData.id,
                    trancheCount: configData.trancheCount,
                    grade_id: configData.grade_id
                });
                const savedConfig = await entityManager.save(newConfig);
                await Promise.all(configData.tranches.map(async (tranch, tri) => {
                    const newTranchConfig = entityManager.create(TranchConfigEntity, {
                        id: tranch.id,
                        tranchMonthCount: tranch.tranchMonthCount,
                        position: (tranch as any)?.position ?? tri,
                        paymentAnnualConfig: savedConfig,
                    });
                    const savedTranchConfig = await entityManager.save(newTranchConfig);
                    await Promise.all(tranch.entries.map(async entry => {
                        const newTranchEntry = entityManager.create(TrancheEntryEntity, {
                            id: entry.id,
                            startDate: entry.startDate,
                            endDate: entry.endDate,
                            tranchConfig: savedTranchConfig
                        });
                        const savedTranchEntry = await entityManager.save(newTranchEntry);
                    }))
                }))
                return {
                    success: true,
                    data: savedConfig,
                    message: "Configuration des tranches effectuées avec succès",
                    error: null
                };
            }
            catch (error) {
                console.error("Erreur lors de la sauvegarde:", error);
                return {
                    success: false,
                    data: null,
                    message: "Erreur lors de la sauvegarde de la configuration",
                    error: error instanceof Error ? error.message : "Erreur inconnue"
                };
            }
        });
    }

    async getPaymentAnnualConfigs(){
        return await AppDataSource.getInstance().transaction(async (entityManager) => {
            try {
                const configs = await entityManager.find(PaymentAnnualConfigEntity, {
                    relations: {
                        tranches: {
                            entries: true
                        }
                    }
                });
                return {
                    success: true,
                    data: configs,
                    message: "Configuration des tranches récupérées avec succès",
                    error: null
                };
            }
            catch (error) {
                console.error("Erreur lors de la récupération:", error);
                return {
                    success: false,
                    data: null,
                    message: "Erreur lors de la récupération de la configuration",
                    error: error instanceof Error ? error.message : "Erreur inconnue"
                };
            }
        });
    }

    async createInitialInscriptionFee(student: StudentEntity): Promise<void> {
        try {
            await this.ensureRepositoriesInitialized();
    
            if (!student.grade) {
                console.log(`Student ${student.id} has no grade, skipping inscription fee.`);
                return;
            }
    
            const config = await this.configRepository.findOne({
                where: { classId: student.grade.id.toString() }
            });
    
            if (!config) {
                console.log(`No payment config found for grade ${student.grade.id}, skipping inscription fee.`);
                return;
            }
    
            const inscriptionFee = student.isNew === false ? config.reInscriptionFee : config.inscriptionFee;
    
            if (inscriptionFee && inscriptionFee > 0) {
                const payment = this.paymentRepository.create({
                    student: student,
                    amount: inscriptionFee,
                    paymentType: 'inscription',
                    paymentMethod: 'cash', // or a default method
                    created_at: new Date(),
                    baseAmount: inscriptionFee,
                    adjustedAmount: inscriptionFee,
                    scholarshipAmount: 0,
                    scholarshipPercentage: 0,
                });
    
                await this.paymentRepository.save(payment);
                console.log(`Created inscription fee payment of ${inscriptionFee} for student ${student.id}`);
            }
        } catch (error) {
            console.error(`Failed to create initial inscription fee for student ${student.id}:`, error);
            // We don't want to throw an error here, as it might fail the student creation process.
            // Logging the error is sufficient.
        }
    }

    /**
     * Frais de réinscription idempotent : pre-check (studentId + schoolYear + paymentType='reinscription'),
     * idempotencyKey `reinsc-{studentId}-{schoolYear}`, reçu via compteur existant (ReceiptCounterEntity).
     * Retourne le paiement existant si déjà présent (ne duplique jamais).
     */
    async createReInscriptionFee(studentId: number, schoolYear: string, externalManager?: any): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const ds = AppDataSource.getInstance();
            const { normalizeSchoolYear } = await import("../lib/schoolYear");
            const canon = normalizeSchoolYear(schoolYear) ?? String(schoolYear);
            const run = async (manager: any) => {
                const studentRepo = manager.getRepository(StudentEntity);
                const paymentRepo = manager.getRepository(PaymentEntity);
                const counterRepo = manager.getRepository(ReceiptCounterEntity);
                const student: any = await studentRepo.findOne({ where: { id: studentId }, relations: ["grade"] });
                if (!student) return { success: false, data: null, message: "Étudiant non trouvé", error: "NOT_FOUND" };
                const idempotencyKey = `reinsc-${studentId}-${canon}`;
                const existing = await paymentRepo.findOne({ where: { idempotencyKey } as any });
                if (existing) return { success: true, data: existing, message: "Réinscription déjà facturée (idempotent)", error: null };
                const dupe = await paymentRepo.findOne({ where: { studentId, schoolYear: canon, paymentType: "reinscription" } as any });
                if (dupe) return { success: true, data: dupe, message: "Réinscription déjà facturée (idempotent)", error: null };
                const cfgRepo = manager.getRepository(PaymentConfigEntity);
                // B6: config canonique d'abord ; fallback legacy EXPLICITE (tracé).
                let config: any = student.grade ? await cfgRepo.findOne({ where: { classId: String(student.grade.id), schoolYear: canon } as any }) : null;
                let configSource: string = config ? "canon" : "none";
                if (!config && student.grade) {
                    const legacy = await cfgRepo.findOne({ where: { classId: String(student.grade.id) } as any });
                    if (legacy) {
                        console.warn(`[reinscription] fallback config legacy sans schoolYear (classId=${student.grade.id}) → année ${canon}. Configurer payment_configs.schoolYear=${canon}.`);
                        config = legacy;
                        configSource = "fallback-legacy";
                    }
                }
                const amount = Number(config?.reInscriptionFee ?? 0);
                if (!(amount > 0)) return { success: false, data: null, message: "Frais de réinscription non configurés", error: "NO_FEE_CONFIG" };
                const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
                const canonYear = await resolveTargetSchoolYear(canon);
                const year = Number(canonYear.slice(0, 4));
                let counter: any = await counterRepo.findOne({ where: { year } }).catch(() => null);
                if (!counter) counter = counterRepo.create({ year, lastNumber: 0 });
                counter.lastNumber = Number(counter.lastNumber || 0) + 1;
                await counterRepo.save(counter);
                const receiptNumber = `R-${year}-${String(counter.lastNumber).padStart(4, "0")}`;
                const payment: any = paymentRepo.create({
                    student, studentId, amount, paymentType: "reinscription", paymentMethod: "cash",
                    schoolYear: canon, installmentNumber: 1, baseAmount: amount, adjustedAmount: amount,
                    scholarshipAmount: 0, scholarshipPercentage: 0, receiptNumber, idempotencyKey,
                    created_at: new Date(),
                } as any);
                const saved = await paymentRepo.save(payment);
                // Mouvement de caisse append-only (best-effort, même tx)
                try {
                    const movRepo = manager.getRepository(CashMovementEntity);
                    await movRepo.save(movRepo.create({
                        direction: "IN", amount, currency: (saved as any).currency ?? undefined,
                        motive: `Réinscription ${student.matricule ?? student.id} ${canon}`.slice(0, 255),
                        reference: receiptNumber, paymentId: (saved as any).id,
                        movementDate: new Date(), schoolYear: canon, idempotencyKey: `pay-${idempotencyKey}`,
                    } as any));
                } catch (e) { console.warn("[reinscription] cash movement ignoré:", e); }
                // B6: metadata audit du choix source (canon vs fallback-legacy).
                const withMeta: any = { ...saved, _configSource: configSource, _schoolYear: canon };
                return { success: true, data: withMeta, message: configSource === "fallback-legacy" ? "Frais de réinscription créés (config legacy, à migrer)" : "Frais de réinscription créés", error: null };
            };
            if (externalManager) return await run(externalManager);
            return await ds.transaction(run);
        } catch (error) {
            return { success: false, data: null, message: "Erreur réinscription", error: error instanceof Error ? error.message : "Erreur inconnue" };
        }
    }

    /**
     * Upsert scopé année (migration 181) : 1 ligne par (classId, schoolYear canonique).
     * - classId normalisé (trim) ; gradeId non-entier → VALIDATION renforcées.
     * - schoolYear explicite non-canon → VALIDATION (jamais de fallback silencieux
     *   sur une valeur fournie) ; absente → resolveTargetSchoolYear (courante/date).
     * - SAVE ÉCRASE TOUJOURS : chaque sauvegarde sans id = upsert qui écrase
     *   l'ancienne ligne en place (id préservé), jamais ALREADY_CONFIGURED.
     *   Le flag `overwrite` reste accepté en no-op pour compatibilité.
     * - Édition par id : mise à jour directe de sa propre ligne.
     * - Coexistence normale↔custom : la config normale (MONTANTS) et la config
     *   personnalisée (ÉCHÉANCIER) coexistent par classe — aucune garde croisée.
     *   Contrainte UQ catchée → rejouée en upsert (jamais ALREADY_CONFIGURED ;
     *   schoolYear implicite re-résolue via resolveTargetSchoolYear, comme le try).
     */
    async saveConfig(configData: IPaymentConfigData & { schoolYear?: string; overwrite?: boolean }): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { normalizeSchoolYear } = await import("../lib/schoolYear");
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const rawClassId = (configData as any)?.classId;
            const classId = String(rawClassId ?? "").trim();
            if (!classId) {
                return { success: false, data: null, message: "Classe manquante (classId requis)", error: "VALIDATION" };
            }
            const asNum = Number(classId);
            if (!Number.isInteger(asNum)) {
                return { success: false, data: null, message: `Classe invalide (gradeId non-entier : ${classId})`, error: "VALIDATION" };
            }
            let canon: string;
            const explicit = (configData as any)?.schoolYear ?? (configData as any)?.school_year;
            if (explicit != null && String(explicit).trim() !== "") {
                const norm = normalizeSchoolYear(explicit);
                if (!norm) {
                    return { success: false, data: null, message: "Année scolaire invalide (attendu YYYY-YYYY)", error: "VALIDATION" };
                }
                canon = norm;
            } else {
                canon = await resolveTargetSchoolYear(undefined);
            }
            // SAVE ÉCRASE TOUJOURS : le flag overwrite (s'il est fourni) est un
            // no-op accepté pour rétro-compat — chaque sauvegarde écrase.
            void ((configData as any)?.overwrite);
            const rawId = (configData as any)?.id;
            const payloadId = rawId != null && String(rawId).trim() !== "" && Number.isInteger(Number(rawId))
                ? Number(rawId) : undefined;

            // Édition de sa propre ligne (id connu) : mise à jour directe, jamais
            // ALREADY_CONFIGURED. Sans id (création) : upsert par clé naturelle.
            let ownExisting: any = null;
            if (payloadId != null) {
                try { ownExisting = await this.configRepository.findOne({ where: { id: payloadId } as any }).catch(() => null); } catch { ownExisting = null; }
            }

            const existingConfig: any = await this.configRepository.findOne({
                where: { classId, schoolYear: canon } as any
            }).catch(() => null);

            // Coexistence normale↔custom : la custom (ÉCHÉANCIER) ne bloque jamais
            // la normale (MONTANTS) — seul l'upsert INTRA-table ci-dessous s'applique.

            // Upsert explicite par clé naturelle (classId, schoolYear canonique).
            // SAVE ÉCRASE TOUJOURS : existant même clé → update en place (id
            // préservé), jamais ALREADY_CONFIGURED. La clé naturelle prime sur l'id.
            const target = existingConfig ?? ownExisting;
            if (target) {
                const { overwrite: _ow, schoolYear: _sy, school_year: _sy2, id: _id, ...rest } = (configData as any) ?? {};
                Object.assign(target, { ...rest, classId, schoolYear: canon });
                const savedConfig = await this.configRepository.save(target);
                return {
                    success: true,
                    data: savedConfig,
                    message: "Configuration mise à jour avec succès",
                    error: null
                };
            } else {
                const { overwrite: _ow, schoolYear: _sy, school_year: _sy2, id: _id, ...rest } = (configData as any) ?? {};
                const newConfig = this.configRepository.create({
                    ...rest,
                    classId,
                    schoolYear: canon,
                    allowScholarship: configData.allowScholarship || false,
                    scholarshipPercentages: configData.scholarshipPercentages || [],
                    scholarshipCriteria: configData.scholarshipCriteria || ''
                } as any);
                const savedConfig = await this.configRepository.save(newConfig);
                return {
                    success: true,
                    data: savedConfig,
                    message: "Configuration créée avec succès",
                    error: null
                };
            }
        } catch (error) {
            const raw = String((error as any)?.message ?? error ?? "");
            if (/UNIQUE|unique|SQLITE_CONSTRAINT/i.test(raw)) {
                // SAVE ÉCRASE TOUJOURS : rejouer en upsert plutôt que bloquer.
                // Course UQ (deux créations concurrentes même clé) → relire la
                // ligne gagnante et l'écraser en place (id préservé).
                try {
                    await this.ensureRepositoriesInitialized();
                    const { normalizeSchoolYear: normalizeRetry } = await import("../lib/schoolYear");
                    const { resolveTargetSchoolYear: resolveRetry } = await import("../lib/yearGuard");
                    const classIdRetry = String((configData as any)?.classId ?? "").trim();
                    const explicitRetry = (configData as any)?.schoolYear ?? (configData as any)?.school_year;
                    let canonRetry: string | null;
                    if (explicitRetry != null && String(explicitRetry).trim() !== "") {
                        canonRetry = normalizeRetry(explicitRetry);
                    } else {
                        // schoolYear implicite (absent du payload) : re-résoudre comme
                        // dans le try principal, au lieu du CONFLICT générique.
                        try { canonRetry = await resolveRetry(undefined); } catch { canonRetry = null; }
                    }
                    if (classIdRetry && Number.isInteger(Number(classIdRetry)) && canonRetry) {
                        const winner: any = await this.configRepository.findOne({ where: { classId: classIdRetry, schoolYear: canonRetry } as any }).catch(() => null);
                        if (winner) {
                            const { overwrite: _owR, schoolYear: _syR, school_year: _sy2R, id: _idR, ...restRetry } = (configData as any) ?? {};
                            Object.assign(winner, { ...restRetry, classId: classIdRetry, schoolYear: canonRetry });
                            const savedRetry = await this.configRepository.save(winner);
                            return { success: true, data: savedRetry, message: "Configuration mise à jour avec succès", error: null };
                        }
                    }
                } catch { /* repli générique ci-dessous */ }
                return { success: false, data: null, message: `Conflit d'unicité sur la configuration (${raw.slice(0, 120)})`, error: raw.slice(0, 200) || "CONFLICT" };
            }
            console.error("Erreur lors de la sauvegarde:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la sauvegarde de la configuration",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    // Configs STRICTEMENT par année : plus de "tout si vide".
    // schoolYear absent/invalide → année courante (compat + warn), jamais de throw brutal.
    // Filtre IN (canon + civil) pour la rétro-compat legacy ('2026' vs '2026-2027').
    async getConfigs(schoolYear?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { normalizeSchoolYear, schoolYearMatchValues } = await import("../lib/schoolYear");
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            if (schoolYear != null && String(schoolYear).trim() !== "" && !normalizeSchoolYear(schoolYear)) {
                console.warn(`[paymentService.getConfigs] schoolYear invalide "${String(schoolYear).slice(0, 32)}" → année courante (compat)`);
            }
            const canon = await resolveTargetSchoolYear(schoolYear);
            const sys = schoolYearMatchValues(canon);
            const configs = await this.configRepository.find({ where: { schoolYear: In(sys) } as any });
            console.log("Configurations récupérées:", configs);
            
            return {
                success: true,
                data: configs.map(config => ({
                    ...config,
                    allowScholarship: Boolean(config.allowScholarship),
                    scholarshipPercentages: Array.isArray(config.scholarshipPercentages) 
                        ? config.scholarshipPercentages 
                        : []
                })),
                message: "Configurations récupérées avec succès",
                error: null
            };
        } catch (error) {
            console.error("Erreur lors de la récupération:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des configurations",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Solde élève factorisé (source unique anti-dépassement).
     * Config canonique schoolYear d'abord, fallback legacy tracé.
     * Filtre schoolYear via matchesSY, split inscription/tuition,
     * bourse active DB + entrante (incomingPct prioritaire si >0).
     * Exclut les paiements soft-deleted.
     */
    private async computeBalance(
        studentId: number,
        canonSY: string,
        manager: any,
        incomingPct: number = 0
    ): Promise<any> {
        const studentRepo = manager.getRepository(StudentEntity);
        const cfgRepo = manager.getRepository(PaymentConfigEntity);
        const payRepo = manager.getRepository(PaymentEntity);
        const schRepo = manager.getRepository(ScholarshipEntity);
        const { matchesSchoolYearValue: matchesSY } = await import("../lib/schoolYear");
        const student: any = await studentRepo.findOne({ where: { id: studentId }, relations: ["grade"] });
        if (!student) throw new Error("Étudiant non trouvé");
        let config: any = student.grade
            ? await cfgRepo.findOne({ where: { classId: String(student.grade.id), schoolYear: canonSY } as any }).catch(() => null)
            : null;
        if (!config && student.grade) {
            const legacy = await cfgRepo.findOne({ where: { classId: String(student.grade.id) } }).catch(() => null);
            if (legacy) console.warn(`[balance] fallback config legacy (classId=${student.grade.id}) → année ${canonSY}.`);
            config = legacy;
        }
        const inscriptionFeeDue = student.isNew === false ? Number(config?.reInscriptionFee || 0) : Number(config?.inscriptionFee || 0);
        const tuitionFeeDue = Number(config?.annualAmount || 0);
        const allPayments: any[] = await payRepo.find({
            where: { student: { id: studentId } } as any,
            order: { created_at: "ASC", id: "ASC" },
        }).catch(() => []);
        const payments = (allPayments || [])
            .filter((p: any) => !(p as any)?.deleted_at && matchesSY((p as any)?.schoolYear, canonSY))
            // Ordre de paiement stable : la colonne imputation_order (migration 180)
            // fait foi, le tag legacy [Imputation:ORDER] reste le repli (1 version).
            .map((p: any) => ({
                ...p,
                imputationOrder: (p as any)?.imputationOrder
                    ?? PaymentService.extractImputationOrder((p as any)?.comment),
            }));
        let paidInscriptionFee = 0;
        let paidTuition = 0;
        for (const p of payments) {
            if ((p as any).paymentType === "inscription" || (p as any).paymentType === "reinscription") {
                paidInscriptionFee += Number((p as any).amount) || 0;
            } else {
                paidTuition += Number((p as any).amount) || 0;
            }
        }
        let active: any = null;
        try { active = await schRepo.findOne({ where: { studentId, isActive: true, schoolYear: canonSY } as any }); } catch { active = null; }
        if (!active) {
            // Bourse fallback inter-années : strict-canon d'abord ; repli toute année
            // active UNIQUEMENT avec warn tracé (must-fix vétéran — anti fuite silencieuse).
            try { active = await schRepo.findOne({ where: { studentId, isActive: true } as any }); } catch { active = null; }
            if (active) console.warn(`[balance] bourse fallback inter-années (studentId=${studentId}) année ${(active as any)?.schoolYear ?? "?"} → année ${canonSY}. Scoper les bourses par schoolYear=${canonSY}.`);
        }
        const pct = Number(incomingPct) > 0 ? Number(incomingPct) : Number(active?.percentage || 0);
        const scholarshipAmount = tuitionFeeDue * (pct / 100);
        const adjustedTuitionFee = tuitionFeeDue - scholarshipAmount;
        const totalDue = inscriptionFeeDue + adjustedTuitionFee;
        const totalPaid = paidInscriptionFee + paidTuition;
        return {
            schoolYear: canonSY,
            student,
            config,
            inscriptionFeeDue,
            tuitionFeeDue,
            paidInscriptionFee,
            paidTuition,
            totalPaid,
            remainingInscriptionFee: Math.max(0, inscriptionFeeDue - paidInscriptionFee),
            remainingTuition: Math.max(0, adjustedTuitionFee - paidTuition),
            totalRemaining: Math.max(0, totalDue - totalPaid),
            scholarshipPercentage: pct,
            scholarshipAmount,
            adjustedTuitionFee,
            totalDue,
            payments,
        };
    }

    /** Colonnes réellement présentes en base (PRAGMA) — fallback vieilles bases pré-migration. */
    private async getTableColumns(ds: { query: (sql: string) => Promise<any[]> }, table: string): Promise<Set<string>> {
        try {
            const rows = await ds.query(`PRAGMA table_info("${table}")`);
            if (Array.isArray(rows)) return new Set(rows.map((r: any) => String(r?.name ?? "")));
        } catch { /* ignore — on suppose le schéma à jour */ }
        return new Set();
    }

    async addPayment(paymentData: IPaymentData): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const ds = AppDataSource.getInstance();
            // B3: année canonique YYYY-YYYY (jamais civile brute).
            const { resolveTargetSchoolYear: resolveSYAdd } = await import("../lib/yearGuard");
            const canonSYAdd = await resolveSYAdd((paymentData as any)?.schoolYear);

            // Rétro-compat : vérifie que les colonnes existent avant usage (vieilles bases pré-migration).
            // PRAGMA vide => suppose schéma à jour (synchronize:true), ne bloque pas.
            const paymentCols = await this.getTableColumns(ds as any, "payments");
            const assumeFullSchema = paymentCols.size === 0;
            const hasReceipt = assumeFullSchema || paymentCols.has("receiptNumber");
            const hasIdem = assumeFullSchema || paymentCols.has("idempotencyKey");
            const hasCurrency = assumeFullSchema || paymentCols.has("currency");
            const hasComment = assumeFullSchema || paymentCols.has("comment");
            // Migration 180 : colonne imputation_order (nom DB snake_case).
            const hasImputation = assumeFullSchema || paymentCols.has("imputation_order");

            const incomingReceipt = (paymentData as any)?.receiptNumber as string | undefined;
            if (incomingReceipt && hasReceipt) {
                try {
                    const existing = await this.paymentRepository.findOne({ where: { receiptNumber: incomingReceipt } as any });
                    if (existing) {
                        return { success: true, data: existing, message: "Paiement déjà enregistré (idempotent)", error: null };
                    }
                } catch (e) { console.warn("[payment] pré-check receiptNumber ignoré (colonne absente ?):", e); }
            }
            const incomingIdem = (paymentData as any)?.idempotencyKey as string | undefined;
            if (incomingIdem && hasIdem) {
                try {
                    const existing = await this.paymentRepository.findOne({ where: { idempotencyKey: incomingIdem } as any });
                    if (existing) {
                        return { success: true, data: existing, message: "Paiement déjà enregistré (idempotent)", error: null };
                    }
                } catch (e) { console.warn("[payment] pré-check idempotencyKey ignoré (colonne absente ?):", e); }
            }

            // B4: compteur atomique + création Payment + CashMovement append-only dans la même tx.
            // NOTE better-sqlite3 : pas d'isolation SERIALIZABLE (incompatible) — transaction
            // standard suffit (1 writer SQLite sérialisé). Verrou pessimistic_write conservé
            // avec fallback si le driver le refuse.
            return await ds.transaction(async (manager) => {
                const studentRepo = manager.getRepository(StudentEntity);
                const scholarshipRepo = manager.getRepository(ScholarshipEntity);
                const paymentRepo = manager.getRepository(PaymentEntity);
                const movementRepo = manager.getRepository(CashMovementEntity);
                const counterRepo = manager.getRepository(ReceiptCounterEntity);

                const student = await studentRepo.findOne({
                    where: { id: paymentData.studentId },
                    relations: ['scholarship']
                });
                if (!student) throw new Error('Étudiant non trouvé');

                let activeScholarship: any = null;
                const scholarshipPercentage = Number(paymentData.annualScholarshipPercentage || paymentData.scholarshipPercentage || 0);
                const scholarshipApplied = paymentData.scholarshipAppliedOnAnnual || scholarshipPercentage > 0;
                if (scholarshipApplied && scholarshipPercentage > 0) {
                    await scholarshipRepo.update(
                        {
                            studentId: student.id,
                            isActive: true,
                            schoolYear: canonSYAdd
                        } as any,
                        { isActive: false } as any
                    );
                    activeScholarship = await scholarshipRepo.save(scholarshipRepo.create({
                        studentId: student.id,
                        percentage: scholarshipPercentage,
                        schoolYear: canonSYAdd,
                        isActive: true,
                        created_at: new Date()
                    } as any));
                }

                // Idempotence intra-tx si un id explicite est rejoué.
                if ((paymentData as any)?.id) {
                    const byId = await paymentRepo.findOne({ where: { id: (paymentData as any).id } });
                    if (byId && (!hasReceipt || (byId as any).receiptNumber)) {
                        return { success: true, data: byId, message: "Paiement déjà enregistré (idempotent)", error: null };
                    }
                }

                // Compteur atomique avec verrou pessimiste (fallback si driver sans lock).
                // better-sqlite3 = 1 writer sérialisé par la transaction : le compteur reste atomique.
                // B3: compteur calé sur l'année canonique (pas l'année civile brute).
                const year = Number(String(canonSYAdd).slice(0, 4)) || new Date().getFullYear();
                let counter: any = null;
                try {
                    counter = await counterRepo.findOne({ where: { year }, lock: { mode: "pessimistic_write" } });
                } catch (lockErr) {
                    console.warn("[payment] pessimistic_write indisponible, fallback lecture simple:", lockErr);
                    counter = await counterRepo.findOne({ where: { year } });
                }
                if (!counter) counter = counterRepo.create({ year, lastNumber: 0 });
                counter.lastNumber = Number(counter.lastNumber || 0) + 1;
                await counterRepo.save(counter);
                const receiptNumber: string | undefined = hasReceipt
                    ? ((paymentData as any)?.receiptNumber
                        || `R-${year}-${String(counter.lastNumber).padStart(4, "0")}`)
                    : undefined;

                // Double-check idempotence sur le numéro généré/fourni (si colonne présente).
                if (hasReceipt && receiptNumber) {
                    try {
                        const duplicate = await paymentRepo.findOne({ where: { receiptNumber } as any });
                        if (duplicate) {
                            return { success: true, data: duplicate, message: "Paiement déjà enregistré (idempotent)", error: null };
                        }
                    } catch (e) { console.warn("[payment] duplicate-check receiptNumber ignoré:", e); }
                }

                const { currencyForCountry: cfc, roundMoney: rm } = await import("../utils/countryCurrency");
                const { SchoolEntity: SE } = await import("../entities/school");
                let cur: any = "GNF";
                try { const sr = manager.getRepository(SE); const sc: any = await sr.findOne({ where: {} }); cur = cfc(sc?.country, "GNF"); } catch { /* défaut */ }
                const roundedAmount = rm(Number((paymentData as any).amount) || 0, cur);

                // ANTI-DEPASSEMENT STRICT : montant>0 et <= reste dû (année canonique, bourse incluse).
                // Exemple : inscription 100000, tentative 2000000 → refus OVERPAYMENT.
                if (!(roundedAmount > 0)) {
                    return { success: false, data: null, message: "Montant invalide : le montant doit être strictement positif", error: "VALIDATION" };
                }
                try {
                    const incomingPctGuard = Number((paymentData as any).annualScholarshipPercentage || (paymentData as any).scholarshipPercentage || 0) || 0;
                    const bal = await this.computeBalance(Number((paymentData as any).studentId), canonSYAdd, manager, incomingPctGuard);
                    if (Number(bal.totalDue) > 0) {
                        const pTypeGuard = String((paymentData as any).paymentType || "tuition");
                        const isInscrGuard = pTypeGuard === "inscription" || pTypeGuard === "reinscription";
                        const remainingGuard = isInscrGuard ? Number(bal.remainingInscriptionFee) : Number(bal.totalRemaining);
                        const dueGuard = isInscrGuard ? Number(bal.inscriptionFeeDue) : Number(bal.totalDue);
                        const paidGuard = isInscrGuard ? Number(bal.paidInscriptionFee) : Number(bal.totalPaid);
                        if (roundedAmount > remainingGuard) {
                            return {
                                success: false,
                                data: null,
                                message: `Dépassement refusé (${pTypeGuard}) — année ${canonSYAdd} : dû ${dueGuard} ${cur}, déjà payé ${paidGuard} ${cur}, reste ${remainingGuard} ${cur}, tentative ${roundedAmount} ${cur}`,
                                error: "OVERPAYMENT"
                            };
                        }
                    } else {
                        console.warn("[payment] solde sans config (totalDue=0) — contrôle dépassement ignoré (compatibilité).");
                    }
                } catch (balErr: any) {
                    if (String(balErr?.message ?? "").includes("Étudiant non trouvé")) throw balErr;
                    console.warn("[payment] garde anti-dépassement best-effort ignorée:", balErr);
                }

                // Mapping rétro-compatible des champs frontend sans colonne dédiée :
                // reference / paymentDate / remise -> comment (payments) + motive/reference (cash_movements).
                // Jamais de perte silencieuse : tout est concaténé et loggé.
                const frontendRef: string = String((paymentData as any)?.reference ?? "").trim();
                const frontendDateRaw: any = (paymentData as any)?.paymentDate;
                const frontendRemise: number = Number((paymentData as any)?.remise ?? 0) || 0;
                const baseComment: string = String((paymentData as any)?.comment ?? "").trim();
                const extraBits: string[] = [];
                if (frontendRef) extraBits.push(`[Réf: ${frontendRef}]`);
                if (frontendRemise > 0) extraBits.push(`[Remise: ${frontendRemise}]`);
                if (frontendDateRaw) extraBits.push(`[Date saisie: ${String(frontendDateRaw)}]`);
                // Ordre d'imputation figé au paiement : colonne imputation_order
                // (migration 180) + tag [Imputation:ORDER] conservé pour compat.
                const rawOrder = String((paymentData as any)?.imputationOrder ?? "").trim();
                const frozenOrder = (PaymentService.IMPUTATION_ORDERS as readonly string[]).includes(rawOrder)
                    ? rawOrder
                    : (PaymentService.extractImputationOrder(baseComment) ?? null);
                const hasImputationTag = /\[Imputation:(FIRST_FIRST|LAST_FIRST|LAST2_THEN_FIRST|LAST3_THEN_FIRST)\]/.test(baseComment);
                if (frozenOrder && !hasImputationTag) extraBits.push(`[Imputation:${frozenOrder}]`);
                const enrichedComment = [baseComment, ...extraBits].filter(Boolean).join(" | ").slice(0, 500) || undefined;
                if (frontendRef || frontendRemise > 0 || frontendDateRaw) {
                    console.log("[payment] champs mappés -> comment/cash:", { frontendRef, frontendDateRaw, frontendRemise, enrichedComment });
                }

                // Construction whitelistée (pas de spread aveugle : reference/paymentDate/remise
                // ne sont pas des colonnes payments et seraient perdues/ignorées sinon).
                const paymentToCreate: any = {
                    amount: roundedAmount,
                    paymentType: (paymentData as any).paymentType,
                    paymentMethod: (paymentData as any).paymentMethod,
                    student: student,
                    studentId: student.id,
                    installmentNumber: Number((paymentData as any).installmentNumber ?? 1),
                    schoolYear: canonSYAdd,
                    scholarshipPercentage: scholarshipPercentage,
                    scholarshipAmount: Number(paymentData.annualScholarshipAmount || paymentData.scholarshipAmount) || 0,
                    adjustedAmount: Number(paymentData.annualAmountAfterScholarship || paymentData.adjustedAmount || paymentData.baseAmount) || 0,
                    baseAmount: Number(paymentData.baseAnnualAmount || paymentData.baseAmount) || 0,
                    scholarshipId: activeScholarship?.id || null,
                    created_at: new Date()
                };
                if (hasReceipt && receiptNumber) paymentToCreate.receiptNumber = receiptNumber;
                if (hasIdem) paymentToCreate.idempotencyKey = (paymentData as any).idempotencyKey ?? null;
                if (hasCurrency) paymentToCreate.currency = cur;
                if (hasComment && enrichedComment) paymentToCreate.comment = enrichedComment;
                // Colonne dédiée (migration 180) : le tag comment reste écrit au-dessus pour compat.
                if (hasImputation && frozenOrder) (paymentToCreate as any).imputationOrder = frozenOrder;

                const payment = paymentRepo.create(paymentToCreate as PaymentCreateData as any);

                const savedPayment = await paymentRepo.save(payment as any);

                // Mouvement de caisse append-only dans la même transaction (jamais UPDATE/DELETE).
                let movementDate: Date = new Date();
                if (frontendDateRaw) {
                    const parsed = new Date(String(frontendDateRaw));
                    if (!Number.isNaN(parsed.getTime())) movementDate = parsed;
                    else console.warn("[payment] paymentDate invalide, fallback aujourd'hui:", frontendDateRaw);
                }
                let motive = `Encaissement scolarité ${(student as any)?.matricule ?? student.id}`;
                if (frontendRef) motive += ` | Réf: ${frontendRef}`;
                if (frontendRemise > 0) motive += ` | Remise: ${frontendRemise}`;
                motive = motive.slice(0, 255);
                const movementToCreate: any = {
                    direction: "IN",
                    amount: roundedAmount,
                    currency: cur,
                    motive,
                    paymentId: (savedPayment as any).id,
                    movementDate,
                    schoolYear: canonSYAdd,
                };
                // cash_movements.reference porte le n° de reçu (réconciliation) ; si pas de
                // receiptNumber (vieille base), y reporter la référence frontend pour ne rien perdre.
                try {
                    const cashCols = await this.getTableColumns(manager as any, "cash_movements");
                    const assumeCashFull = cashCols.size === 0;
                    const hasCashRef = assumeCashFull || cashCols.has("reference");
                    const hasCashIdem = assumeCashFull || cashCols.has("idempotencyKey");
                    if (hasCashRef) movementToCreate.reference = receiptNumber ?? (frontendRef.slice(0, 20) || undefined);
                    if (hasCashIdem && (paymentData as any).idempotencyKey) movementToCreate.idempotencyKey = `pay-${(paymentData as any).idempotencyKey}`;
                } catch {
                    movementToCreate.reference = receiptNumber ?? (frontendRef.slice(0, 20) || undefined);
                    if ((paymentData as any).idempotencyKey) movementToCreate.idempotencyKey = `pay-${(paymentData as any).idempotencyKey}`;
                }
                await movementRepo.save(movementRepo.create(movementToCreate as any));

                return {
                    success: true,
                    data: savedPayment,
                    message: "Paiement enregistré avec succès",
                    error: null
                };
            });
        } catch (error) {
            console.error("Erreur lors de l'ajout du paiement:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de l'enregistrement du paiement",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    // Paiements STRICTEMENT par année : défaut année courante + where (anti fuite inter-années).
    // schoolYear absent/invalide → courante (compat + warn). Callers à 2 args inchangés.
    async getPayments(page: number = 1, limit: number = 10, schoolYear?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { normalizeSchoolYear, schoolYearMatchValues } = await import("../lib/schoolYear");
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            if (schoolYear != null && String(schoolYear).trim() !== "" && !normalizeSchoolYear(schoolYear)) {
                console.warn(`[paymentService.getPayments] schoolYear invalide "${String(schoolYear).slice(0, 32)}" → année courante (compat)`);
            }
            const canon = await resolveTargetSchoolYear(schoolYear);
            const sys = schoolYearMatchValues(canon);
            const [payments, total] = await this.paymentRepository.findAndCount({
                where: { schoolYear: In(sys) } as any,
                relations: ['student', 'scholarship'],
                skip: (page - 1) * limit,
                take: limit,
                order: { created_at: 'DESC' }
            });

            return {
                success: true,
                data: { payments, total },
                message: "Paiements récupérés avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    // Façade fusion paie → accountingService.teacherPay (source unique).
    // Garanties conservées : référence PAY-ENS-YYYY-XXXX, CashMovement OUT,
    // UQ prof+month, idempotence scopée key+prof+month. Ancien code conservé
    // via délégation (aucune duplication de transaction).
    async addProfessorPayment(paymentData: IProfessorPaymentData & { idempotencyKey?: string } & { prime?: number; transport?: number; avance?: number; retenue?: number }): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { accountingService } = await import("./accountingService");
            const r: any = await accountingService.teacherPay(
                Number((paymentData as any).professorId),
                (paymentData as any).month,
                { ...(paymentData as any) },
            );
            return { success: r.success, data: r.data, message: r.message, error: r.error };
        } catch (error) {
            console.error('Erreur détaillée:', error);
            return {
                success: false,
                data: null,
                message: error instanceof Error ? error.message : "Erreur lors de l'enregistrement",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    // B3: somme scopée par schoolYear canonique (2e arg optionnel, défaut année courante).
    // Évite la fuite inter-années : seuls les paiements de l'année comptent.
    // Délègue à computeBalance (source unique anti-dépassement).
    async getPaymentsByStudent(studentId: number, schoolYear?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const canonSY = await resolveTargetSchoolYear(schoolYear);
            const ds = AppDataSource.getInstance();
            const bal = await this.computeBalance(studentId, canonSY, ds, 0);
            const responseData = {
                schoolYear: bal.schoolYear,
                inscriptionFeeDue: bal.inscriptionFeeDue,
                tuitionFeeDue: bal.tuitionFeeDue,
                paidInscriptionFee: bal.paidInscriptionFee,
                paidTuition: bal.paidTuition,
                totalPaid: bal.totalPaid,
                remainingInscriptionFee: bal.remainingInscriptionFee,
                remainingTuition: bal.remainingTuition,
                totalRemaining: bal.totalRemaining,
                scholarshipPercentage: bal.scholarshipPercentage,
                scholarshipAmount: bal.scholarshipAmount,
                adjustedTuitionFee: bal.adjustedTuitionFee,
                totalDue: bal.totalDue,
                payments: bal.payments
            };
            return { success: true, data: responseData, error: "", message: "Paiements de l'étudiant récupérés avec succès" };
        } catch (error) {
            console.error(`Erreur lors de la récupération des paiements pour l\'étudiant ${studentId}:`, error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des paiements",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Statuts de frais groupés (écran Réinscription) — une seule passe SQL
     * pour tous les élèves, sans audit par élève. Reproduit exactement la
     * classification de l'ancien couple computeBalance + filtre cible.
     */
    async getFeeStatusesBatch(
        studentIds: number[],
        schoolYear?: string
    ): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const { matchesSchoolYearValue: matchesSY } = await import("../lib/schoolYear");
            const { classifyFeeStatus } = await import("../lib/feeStatus");
            const canonSY = await resolveTargetSchoolYear(schoolYear);
            const rawTargetSY = schoolYear != null && String(schoolYear).trim() !== "" ? String(schoolYear) : canonSY;
            const ids = [...new Set((Array.isArray(studentIds) ? studentIds : [])
                .map((n) => Number(n))
                .filter((n) => Number.isFinite(n) && n > 0))];
            const statuses: Record<number, { feeStatus: "paid" | "partial" | "unpaid" | "unknown"; paidTargetYear: boolean }> = {};
            if (ids.length === 0) {
                return { success: true, data: { schoolYear: canonSY, statuses }, message: "Statuts de frais récupérés", error: null };
            }
            const ds = AppDataSource.getInstance();
            const manager = ds.manager;
            const studentRepo = manager.getRepository(StudentEntity);
            const cfgRepo = manager.getRepository(PaymentConfigEntity);
            const payRepo = manager.getRepository(PaymentEntity);
            const schRepo = manager.getRepository(ScholarshipEntity);
            const chunk = <T,>(arr: T[], size: number): T[][] => {
                const out: T[][] = [];
                for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
                return out;
            };

            const students: any[] = [];
            for (const part of chunk(ids, 400)) {
                const rows = await studentRepo.find({ where: { id: In(part) } as any, relations: ["grade"] });
                students.push(...rows);
            }
            const classIds = [...new Set(students
                .map((s) => s?.grade?.id)
                .filter((v) => v != null)
                .map(String))];
            const configs: any[] = [];
            for (const part of chunk(classIds, 400)) {
                const rows = await cfgRepo.find({ where: { classId: In(part) } as any }).catch(() => []);
                configs.push(...rows);
            }
            const configByClassYear = new Map<string, any>();
            const configByClassFallback = new Map<string, any>();
            for (const cfg of configs) {
                const key = String(cfg.classId);
                if (cfg.schoolYear === canonSY && !configByClassYear.has(key)) configByClassYear.set(key, cfg);
                if (!configByClassFallback.has(key)) configByClassFallback.set(key, cfg);
            }

            const scholarships: any[] = [];
            for (const part of chunk(ids, 400)) {
                const rows = await schRepo.find({ where: { studentId: In(part), isActive: true } as any }).catch(() => []);
                scholarships.push(...rows);
            }
            const schByStudent = new Map<number, any>();
            for (const sc of scholarships) {
                const sid = Number(sc.studentId);
                const existing = schByStudent.get(sid);
                if (!existing) { schByStudent.set(sid, sc); continue; }
                if (matchesSY(sc.schoolYear, canonSY) && !matchesSY(existing.schoolYear, canonSY)) schByStudent.set(sid, sc);
            }

            const paymentsByStudent = new Map<number, any[]>();
            for (const part of chunk(ids, 400)) {
                const rows = await payRepo.find({ where: { student: { id: In(part) } } as any }).catch(() => []);
                for (const p of rows) {
                    const sid = Number((p as any).studentId ?? (p as any)?.student?.id);
                    if (!Number.isFinite(sid)) continue;
                    const arr = paymentsByStudent.get(sid) ?? [];
                    arr.push(p);
                    paymentsByStudent.set(sid, arr);
                }
            }

            const studentById = new Map<number, any>(students.map((s) => [Number(s.id), s]));
            for (const id of ids) {
                const student: any = studentById.get(id);
                if (!student) {
                    statuses[id] = { feeStatus: "unknown", paidTargetYear: false };
                    continue;
                }
                const pays = (paymentsByStudent.get(id) ?? []).filter(
                    (p: any) => !(p as any)?.deleted_at && matchesSY((p as any)?.schoolYear, canonSY)
                );
                const targetPays = pays.filter((p: any) => matchesSY((p as any)?.schoolYear, rawTargetSY));
                if (targetPays.length === 0) {
                    statuses[id] = classifyFeeStatus(pays, targetPays, 0, 0);
                    continue;
                }
                const gradeId = student.grade?.id != null ? String(student.grade.id) : null;
                const cfg = (gradeId ? configByClassYear.get(gradeId) : null)
                    ?? (gradeId ? configByClassFallback.get(gradeId) : null)
                    ?? null;
                const inscriptionFeeDue = student.isNew === false ? Number(cfg?.reInscriptionFee || 0) : Number(cfg?.inscriptionFee || 0);
                const tuitionFeeDue = Number(cfg?.annualAmount || 0);
                const active = schByStudent.get(id);
                const pct = Number(active?.percentage || 0);
                const adjustedTuitionFee = tuitionFeeDue - tuitionFeeDue * (pct / 100);
                const totalDue = inscriptionFeeDue + adjustedTuitionFee;
                const totalPaid = pays.reduce((a: number, p: any) => a + Number((p as any).amount ?? 0), 0);
                statuses[id] = classifyFeeStatus(pays, targetPays, totalDue, totalPaid);
            }

            return { success: true, data: { schoolYear: canonSY, statuses }, message: "Statuts de frais récupérés", error: null };
        } catch (error) {
            console.error("Erreur lors de la récupération groupée des statuts de frais:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des statuts de frais",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    async getConfigByClass(classId: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const config = await this.configRepository.findOne({
                where: { classId }
            });

            return {
                success: true,
                data: config,
                message: "Configuration récupérée avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération de la configuration",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Reste dû — corrigé : scopé schoolYear canonique, bourse incluse.
     * Délègue à getPaymentsByStudent (source unique). Conservé pour compatibilité.
     */
    async getRemainingAmount(studentId: number, schoolYear?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const r = await this.getPaymentsByStudent(studentId, schoolYear);
            if (!r.success || !r.data) {
                return { success: false, data: null, message: (r as any)?.message || "Étudiant ou classe non trouvé", error: "STUDENT_OR_GRADE_NOT_FOUND" };
            }
            const d: any = r.data;
            return {
                success: true,
                data: {
                    remaining: d.totalRemaining,
                    totalRemaining: d.totalRemaining,
                    remainingInscriptionFee: d.remainingInscriptionFee,
                    remainingTuition: d.remainingTuition,
                    totalDue: d.totalDue,
                    totalPaid: d.totalPaid,
                    schoolYear: d.schoolYear
                },
                message: "Montant restant calculé avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors du calcul du montant restant",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * UPDATE comptable élève (annulation comptable partielle, jamais DELETE SQL).
     * Whitelist : amount, paymentMethod, paymentType, comment, installmentNumber.
     * Si amount augmente : delta <= reste disponible (hors paiement courant) sinon OVERPAYMENT.
     * Ajustement caisse append-only (IN si hausse, OUT si baisse), même transaction.
     * Guards RBAC/année/unlock portés par events.ts (requireYearWrite + requireAccountingUnlock fresh + audit).
     */
    async updatePayment(id: number, patch: any = {}): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const ds = AppDataSource.getInstance();
            return await ds.transaction(async (manager) => {
                const payRepo = manager.getRepository(PaymentEntity);
                const movRepo = manager.getRepository(CashMovementEntity);
                const pay: any = await payRepo.findOne({ where: { id } as any, relations: ["student"] as any }).catch(() => null)
                    ?? await payRepo.findOne({ where: { id } as any }).catch(() => null);
                if (!pay || (pay as any)?.deleted_at) return { success: false, data: null, message: "Paiement introuvable", error: "NOT_FOUND" };
                const allowed: any = {};
                if (patch?.amount !== undefined) allowed.amount = patch.amount;
                if (typeof patch?.paymentMethod === "string") allowed.paymentMethod = patch.paymentMethod;
                if (typeof patch?.paymentType === "string") allowed.paymentType = patch.paymentType;
                if (typeof patch?.type === "string" && !allowed.paymentType) allowed.paymentType = patch.type;
                if (typeof patch?.comment === "string") allowed.comment = String(patch.comment).slice(0, 500);
                if (patch?.installmentNumber !== undefined) allowed.installmentNumber = Number(patch.installmentNumber) || 1;
                if (!Object.keys(allowed).length) return { success: false, data: null, message: "Aucun champ modifiable (amount/paymentMethod/paymentType/comment/installmentNumber)", error: "VALIDATION" };

                const oldAmount = Number((pay as any).amount) || 0;
                const oldType = String((pay as any).paymentType || "tuition");
                const canonSY: string = String((pay as any).schoolYear || patch?.schoolYear || "");
                const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
                const canon = await resolveTargetSchoolYear(canonSY || undefined);
                const { currencyForCountry: cfcU, roundMoney: rmU } = await import("../utils/countryCurrency");
                const { SchoolEntity: SEU } = await import("../entities/school");
                let curU: any = (pay as any).currency || "GNF";
                try { const sr = manager.getRepository(SEU); const sc: any = await sr.findOne({ where: {} }); curU = (pay as any).currency || cfcU(sc?.country, "GNF"); } catch { /* défaut */ }

                let newAmount = oldAmount;
                if (allowed.amount !== undefined) {
                    newAmount = rmU(Number(allowed.amount) || 0, curU);
                    if (!(newAmount > 0)) return { success: false, data: null, message: "Montant invalide : strictement positif requis", error: "VALIDATION" };
                }
                const newType = String(allowed.paymentType || oldType);
                // Garde dépassement sur augmentation : disponible hors paiement courant.
                if (newAmount > oldAmount || newType !== oldType) {
                    const bal = await this.computeBalance(Number((pay as any).studentId ?? (pay as any)?.student?.id), canon, manager, 0);
                    if (Number(bal.totalDue) > 0) {
                        const isOldInscr = oldType === "inscription" || oldType === "reinscription";
                        const paidInscrExcl = Number(bal.paidInscriptionFee) - (isOldInscr ? oldAmount : 0);
                        const totalPaidExcl = Number(bal.totalPaid) - oldAmount;
                        const isNewInscr = newType === "inscription" || newType === "reinscription";
                        const maxAllowed = isNewInscr
                            ? Math.max(0, Number(bal.inscriptionFeeDue) - paidInscrExcl)
                            : Math.max(0, Number(bal.totalDue) - totalPaidExcl);
                        const dueRef = isNewInscr ? Number(bal.inscriptionFeeDue) : Number(bal.totalDue);
                        const paidRef = isNewInscr ? paidInscrExcl : totalPaidExcl;
                        const avail = Math.max(0, maxAllowed);
                        if (newAmount > avail) {
                            return {
                                success: false, data: null,
                                message: `Augmentation refusée (${oldType}→${newType}) — année ${canon} : dû ${dueRef} ${curU}, déjà payé (hors courant) ${paidRef} ${curU}, disponible ${avail} ${curU}, demandé ${newAmount} ${curU}`,
                                error: "OVERPAYMENT"
                            };
                        }
                    }
                }
                if (allowed.amount !== undefined) allowed.amount = newAmount;
                Object.assign(pay, allowed);
                // Recalcul base/adjusted : réaligner les snapshots annuels si absents.
                try {
                    const bal2 = await this.computeBalance(Number((pay as any).studentId ?? (pay as any)?.student?.id), canon, manager, 0);
                    if (!(Number((pay as any).baseAmount) > 0)) (pay as any).baseAmount = Number(bal2.totalDue) || (pay as any).baseAmount;
                    if (!(Number((pay as any).adjustedAmount) > 0)) (pay as any).adjustedAmount = Number(bal2.totalDue) || (pay as any).adjustedAmount;
                } catch { /* best-effort */ }
                const saved: any = await payRepo.save(pay);
                // Contre-écriture d'ajustement append-only (jamais UPDATE du mouvement d'origine).
                // Must-fix vétéran : clé UUID fraîche OBLIGATOIRE (VALIDATION si absente/invalide),
                // plus de fallback déterministe pay-update-{id}-{newAmount} (réutilisable → doublons).
                const delta = newAmount - oldAmount;
                if (delta !== 0) {
                    // Clé tolérante aux alias (`idempotencyKey` | `key` | `idempotency_key`)
                    // — le handler IPC normalise déjà via pickIdempotencyKey.
                    const rawKey = (patch as any)?.idempotencyKey ?? (patch as any)?.key ?? (patch as any)?.idempotency_key;
                    if (!this.isUuidKey(rawKey)) return { success: false, data: null, message: "Clé d'idempotence UUID fraîche requise pour updatePayment (idempotencyKey manquant/invalide)", error: "VALIDATION" };
                    const adjKey = `pay-update-${String(rawKey).trim()}`;
                    const existingAdj = await movRepo.findOne({ where: { idempotencyKey: adjKey } as any }).catch(() => null);
                    if (existingAdj) return { success: true, data: saved, message: "Paiement déjà mis à jour (idempotent)", error: null };
                    await movRepo.save(movRepo.create({
                        direction: delta > 0 ? "IN" : "OUT",
                        amount: Math.abs(delta),
                        currency: curU,
                        motive: `Ajustement paiement #${id} (${oldAmount}→${newAmount})`.slice(0, 255),
                        reference: (saved as any)?.receiptNumber ?? undefined,
                        paymentId: id,
                        movementDate: new Date(),
                        schoolYear: canon,
                        idempotencyKey: adjKey,
                    } as any));
                }
                return { success: true, data: saved, message: "Paiement mis à jour", error: null };
            });
        } catch (error) {
            return { success: false, data: null, message: "Erreur lors de la mise à jour du paiement", error: error instanceof Error ? error.message : "Erreur inconnue" };
        }
    }

    /**
     * CANCEL comptable élève : soft-delete via deleted_at + contre-écriture CashMovement OUT
     * (même transaction) + tag comment [Annulé: motif]. Jamais de DELETE SQL.
     * Must-fix vétéran — idempotence par cycle :
     * - idempotencyKey UUID fourni OBLIGATOIRE, sinon VALIDATION (plus de clé fixe
     *   pay-cancel-{id} réutilisée après restore qui bloquerait le re-cancel).
     * - Rejeu même clé → idempotent sans doublon (mouvement existant retrouvé).
     * - Séquence cancel→restore→re-cancel : chaque cycle a sa clé fraîche →
     *   contre-écriture OUT à chaque annulation, IN à chaque restauration.
     * - Déjà annulé (nouvelle clé) → idempotent sans nouvelle écriture (pas de double OUT).
     */
    async cancelPayment(id: number, motif?: string, idempotencyKey?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            if (!Number.isFinite(Number(id))) return { success: false, data: null, message: "Paiement invalide (id requis)", error: "VALIDATION" };
            // Tolérance d'appel : si `motif` porte en fait l'UUID (appel à 2 args),
            // le promouvoir en clé plutôt que de faux-VALIDATION.
            let key = idempotencyKey;
            let reasonIn = motif;
            if (!this.isUuidKey(key) && this.isUuidKey(reasonIn)) {
                key = reasonIn;
                reasonIn = "";
            }
            if (!this.isUuidKey(key)) return { success: false, data: null, message: "Clé d'idempotence UUID fraîche requise pour cancelPayment (idempotencyKey manquant/invalide)", error: "VALIDATION" };
            const cancelKey = `pay-cancel-${String(key).trim()}`;
            const ds = AppDataSource.getInstance();
            return await ds.transaction(async (manager) => {
                const payRepo = manager.getRepository(PaymentEntity);
                const movRepo = manager.getRepository(CashMovementEntity);
                const pay: any = await payRepo.findOne({ where: { id } as any }).catch(() => null);
                if (!pay) return { success: false, data: null, message: "Paiement introuvable", error: "NOT_FOUND" };
                // Rejeu même cycle → mouvement déjà écrit → idempotent (répare l'état si besoin).
                const existing = await movRepo.findOne({ where: { idempotencyKey: cancelKey } as any }).catch(() => null);
                if (existing) {
                    if (!(pay as any)?.deleted_at) {
                        (pay as any).deleted_at = new Date();
                        await payRepo.save(pay);
                    }
                    return { success: true, data: pay, message: "Paiement déjà annulé (idempotent)", error: null };
                }
                // Déjà annulé par un cycle précédent (autre clé) → idempotent sans double OUT.
                if ((pay as any)?.deleted_at) return { success: true, data: pay, message: "Paiement déjà annulé (idempotent)", error: null };
                const reason = String(reasonIn ?? "").trim().slice(0, 200) || "sans motif";
                const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
                const canon = await resolveTargetSchoolYear((pay as any)?.schoolYear);
                (pay as any).comment = `${String((pay as any)?.comment ?? "").trim()} [Annulé: ${reason}]`.trim().slice(0, 500) || `[Annulé: ${reason}]`;
                (pay as any).deleted_at = new Date();
                const saved: any = await payRepo.save(pay);
                await movRepo.save(movRepo.create({
                    direction: "OUT",
                    amount: Number((pay as any).amount) || 0,
                    currency: (pay as any).currency || "GNF",
                    motive: `Contre-écriture annulation paiement #${id} (${reason})`.slice(0, 255),
                    reference: (pay as any)?.receiptNumber ?? `ANN-P-${id}`,
                    paymentId: id,
                    movementDate: new Date(),
                    schoolYear: canon,
                    idempotencyKey: cancelKey,
                } as any));
                return { success: true, data: saved, message: `Paiement #${id} annulé avec contre-écriture`, error: null };
            });
        } catch (error) {
            return { success: false, data: null, message: "Erreur lors de l'annulation du paiement", error: error instanceof Error ? error.message : "Erreur inconnue" };
        }
    }

    /** RESTORE : lève le soft-delete + contre-écriture IN (même transaction).
     * Must-fix vétéran — clé par cycle (UUID obligatoire, VALIDATION sinon).
     * Rejeu même clé → idempotent ; déjà actif → idempotent sans double IN.
     * Signature tolérante (id, motif?, key?) : le 2e arg peut porter la clé
     * (appel façade à 2 args) ou un motif optionnel (appel IPC à 3 args).
     */
    async restorePayment(id: number, motifOrKey?: string, maybeKey?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            if (!Number.isFinite(Number(id))) return { success: false, data: null, message: "Paiement invalide (id requis)", error: "VALIDATION" };
            const idempotencyKey = this.isUuidKey(maybeKey) ? maybeKey : this.isUuidKey(motifOrKey) ? motifOrKey : undefined;
            if (!this.isUuidKey(idempotencyKey)) return { success: false, data: null, message: "Clé d'idempotence UUID fraîche requise pour restorePayment (idempotencyKey manquant/invalide)", error: "VALIDATION" };
            const restoreKey = `pay-restore-${String(idempotencyKey).trim()}`;
            const ds = AppDataSource.getInstance();
            return await ds.transaction(async (manager) => {
                const payRepo = manager.getRepository(PaymentEntity);
                const movRepo = manager.getRepository(CashMovementEntity);
                const pay: any = await payRepo.findOne({ where: { id } as any, withDeleted: true } as any).catch(() => null)
                    ?? await payRepo.findOne({ where: { id } as any }).catch(() => null);
                if (!pay) return { success: false, data: null, message: "Paiement introuvable", error: "NOT_FOUND" };
                const existing = await movRepo.findOne({ where: { idempotencyKey: restoreKey } as any }).catch(() => null);
                if (existing) {
                    if ((pay as any)?.deleted_at) {
                        (pay as any).deleted_at = null as any;
                        await payRepo.save(pay);
                    }
                    return { success: true, data: pay, message: "Paiement déjà restauré (idempotent)", error: null };
                }
                if (!(pay as any)?.deleted_at) return { success: true, data: pay, message: "Paiement déjà actif (idempotent)", error: null };
                const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
                const canon = await resolveTargetSchoolYear((pay as any)?.schoolYear);
                (pay as any).deleted_at = null as any;
                (pay as any).comment = `${String((pay as any)?.comment ?? "").trim()} [Restauré]`.trim().slice(0, 500);
                const saved: any = await payRepo.save(pay);
                await movRepo.save(movRepo.create({
                    direction: "IN",
                    amount: Number((pay as any).amount) || 0,
                    currency: (pay as any).currency || "GNF",
                    motive: `Contre-écriture restauration paiement #${id}`.slice(0, 255),
                    reference: (pay as any)?.receiptNumber ?? `RES-P-${id}`,
                    paymentId: id,
                    movementDate: new Date(),
                    schoolYear: canon,
                    idempotencyKey: restoreKey,
                } as any));
                return { success: true, data: saved, message: `Paiement #${id} restauré avec contre-écriture`, error: null };
            });
        } catch (error) {
            return { success: false, data: null, message: "Erreur lors de la restauration du paiement", error: error instanceof Error ? error.message : "Erreur inconnue" };
        }
    }

    // Façade : mise à jour whitelistée via accountingService (montant ajusté + caisse append-only).
    async updateProfessorPayment(paymentData: IPaymentServiceParams['updateProfessorPayment']): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { accountingService } = await import("./accountingService");
            const r: any = await accountingService.professorPaymentUpdate(Number((paymentData as any).id), paymentData);
            return { success: r.success, data: r.data, message: r.message, error: r.error };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la mise à jour du paiement",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /** Façade annulation comptable prof → accountingService.professorPaymentCancel (clé par cycle). */
    async cancelProfessorPayment(id: number, motif?: string, idempotencyKey?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { accountingService } = await import("./accountingService");
            const r: any = await accountingService.professorPaymentCancel(Number(id), motif, idempotencyKey);
            return { success: r.success, data: r.data, message: r.message, error: r.error };
        } catch (error) {
            return { success: false, data: null, message: "Erreur lors de l'annulation du paiement professeur", error: error instanceof Error ? error.message : "Erreur inconnue" };
        }
    }

    /** Façade restauration prof → accountingService.professorPaymentRestore (clé par cycle). */
    async restoreProfessorPayment(id: number, motifOrKey?: string, maybeKey?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { accountingService } = await import("./accountingService");
            const r: any = await accountingService.professorPaymentRestore(Number(id), motifOrKey as any, maybeKey as any);
            return { success: r.success, data: r.data, message: r.message, error: r.error };
        } catch (error) {
            return { success: false, data: null, message: "Erreur lors de la restauration du paiement professeur", error: error instanceof Error ? error.message : "Erreur inconnue" };
        }
    }

    // Façade lecture seule vers accountingService.professorPaymentsList.
    async getProfessorPayments(filters: any): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { accountingService } = await import("./accountingService");
            const r: any = await accountingService.professorPaymentsList(filters ?? {});
            return { success: r.success, data: r.data, message: r.message, error: r.error };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des paiements",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    // Façade lecture seule vers accountingService.professorPaymentsStats.
    async getProfessorPaymentStats(): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { accountingService } = await import("./accountingService");
            const r: any = await accountingService.professorPaymentsStats();
            return { success: r.success, data: r.data, message: r.message, error: r.error };
        } catch (error) {
            console.error('Erreur lors du calcul des statistiques:', error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des statistiques",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    async getProfessorPaymentById(paymentId: number): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const payment = await this.professorPaymentRepository.findOne({
                where: { id: paymentId },
                relations: ['professor']
            });

            if (!payment) {
                return {
                    success: false,
                    data: null,
                    message: "Paiement non trouvé",
                    error: "PAYMENT_NOT_FOUND"
                };
            }

            return {
                success: true,
                data: payment,
                message: "Paiement récupéré avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération du paiement",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    async getActiveByStudent(studentId: number, schoolYear?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const canonSY = await resolveTargetSchoolYear(schoolYear);
            const scholarship = await this.scholarshipRepository.findOne({
                where: { 
                    studentId,
                    isActive: true,
                    schoolYear: canonSY
                } as any
            });

            return {
                success: true,
                data: scholarship,
                message: "Bourse active récupérée avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération de la bourse active",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    // Paiements récents STRICTEMENT par année : défaut année courante + filtre (élèves).
    // Couvre les élèves ; les paies profs passent par getRecentProfessorPayments (dashboard)
    // et professorPaymentsList (fenêtre mois→canon). Année vide → [].
    // Miroir de DashboardService.getRecentPayments (anti-récidive orphelins prod
    // 2026-2027 SECONDAIRE) : exige l'élève joint vivant ET de la même année
    // (filtre student.schoolYear en plus de payment.schoolYear). STRICT comme le
    // compteur élèves (IN canon+civil, NULL exclus — divergence NULL alignée,
    // documentée côté dashboard).
    async getRecentPayments(limit: number = 5, schoolYear?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.trunc(Number(limit)) : 5;
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const { schoolYearMatchValues } = await import("../lib/schoolYear");
            const sy = await resolveTargetSchoolYear(schoolYear);
            const sys = schoolYearMatchValues(sy);
            const inYearStrict = (v: unknown): boolean => {
                if (typeof v !== "string") return false;
                const s = v.trim();
                return s !== "" && sys.includes(s);
            };
            const payments = await this.paymentRepository.find({
                relations: ['student'],
                order: { created_at: 'DESC' },
                take: Math.max(safeLimit * 3, safeLimit + 10)
            });
            const scoped = payments.filter((p: unknown) => {
                const pay = p as { schoolYear?: unknown; student?: { schoolYear?: unknown } | null };
                if (!inYearStrict(pay?.schoolYear)) return false;
                const st = pay?.student;
                if (st == null) return false;
                return inYearStrict((st as { schoolYear?: unknown })?.schoolYear);
            }).slice(0, safeLimit);

            return {
                success: true,
                data: scoped,
                message: "Paiements récents récupérés avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des paiements récents",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    async getHistoryByStudent(studentId: number): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            
            const payments = await this.paymentRepository.find({
                where: { student: { id: studentId } },
                relations: ['student', 'scholarship'],
                order: { created_at: 'DESC' }
            });

            // Formater les données pour l'affichage
            const formattedPayments = payments.map(payment => ({
                id: payment.id,
                amount: payment.amount,
                paymentDate: payment.created_at,
                paymentMethod: payment.paymentMethod,
                feeType: payment.paymentType, // 'inscription' ou 'tuition'
                comment: payment.comment || '',
                scholarshipPercentage: payment.scholarshipPercentage || 0,
                scholarshipAmount: payment.scholarshipAmount || 0,
                baseAmount: payment.baseAmount || payment.amount,
                adjustedAmount: payment.adjustedAmount || payment.amount
            }));

            return {
                success: true,
                data: formattedPayments,
                message: "Historique des paiements récupéré avec succès",
                error: null
            };
        } catch (error) {
            console.error(`Erreur lors de la récupération de l'historique pour l'étudiant ${studentId}:`, error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération de l'historique des paiements",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    // Paiements du jour STRICTEMENT par année : défaut année courante + where (anti fuite inter-années).
    async getPaymentsByDate(date: string, schoolYear?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { normalizeSchoolYear, schoolYearMatchValues } = await import("../lib/schoolYear");
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            if (schoolYear != null && String(schoolYear).trim() !== "" && !normalizeSchoolYear(schoolYear)) {
                console.warn(`[paymentService.getPaymentsByDate] schoolYear invalide "${String(schoolYear).slice(0, 32)}" → année courante (compat)`);
            }
            const canon = await resolveTargetSchoolYear(schoolYear);
            const sys = schoolYearMatchValues(canon);

            // Créer les dates de début et fin de journée
            const startOfDay = new Date(date);
            startOfDay.setHours(0, 0, 0, 0);

            const endOfDay = new Date(date);
            endOfDay.setHours(23, 59, 59, 999);

            // Récupérer tous les paiements de la journée avec les relations
            const payments = await this.paymentRepository.find({
                where: {
                    created_at: Between(startOfDay, endOfDay),
                    schoolYear: In(sys),
                } as any,
                relations: ['student', 'student.grade'],
                order: {
                    created_at: 'ASC'
                }
            });
            
            return {
                success: true,
                data: payments,
                message: `${payments.length} paiement(s) trouvé(s) pour le ${date}`,
                error: null
            };
        } catch (error) {
            console.error(`Erreur lors de la récupération des paiements du ${date}:`, error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des paiements journaliers",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    // Configurations personnalisées — persistance réelle (migration 180).
    // Remplace l'ancien Map mémoire volatile. Clé naturelle : (gradeId, schoolYear canonique).
    private parseConfigBlock(raw: unknown): any | undefined {
        if (raw == null) return undefined;
        if (typeof raw === "object") return raw as any;
        if (typeof raw === "string" && raw.trim() !== "") {
            try { return JSON.parse(raw); } catch { return undefined; }
        }
        return undefined;
    }

    private stringifyConfigBlock(value: unknown): string | null {
        if (value == null) return null;
        if (typeof value === "string") {
            const t = value.trim();
            if (t === "") return null;
            try { JSON.parse(t); return t; } catch { return null; }
        }
        try { return JSON.stringify(value); } catch { return null; }
    }

    private toCustomConfigDTO(e: any): any {
        const monthlyConfig = this.parseConfigBlock(e?.monthlyConfig);
        const installmentConfig = this.parseConfigBlock(e?.installmentConfig);
        let customSchedule = this.parseConfigBlock(e?.customSchedule);
        // Ravive les dueDate ISO en Date (parité avec l'ancien stockage mémoire).
        try {
            if (customSchedule && Array.isArray((customSchedule as any).schedules)) {
                (customSchedule as any).schedules = (customSchedule as any).schedules.map((s: any) => ({
                    ...s,
                    dueDate: typeof s?.dueDate === "string" ? new Date(s.dueDate) : s?.dueDate,
                }));
            }
        } catch { /* best-effort */ }
        return {
            id: e?.id,
            gradeId: Number(e?.gradeId),
            name: e?.name,
            paymentType: e?.paymentType,
            ...(monthlyConfig !== undefined ? { monthlyConfig } : {}),
            ...(installmentConfig !== undefined ? { installmentConfig } : {}),
            ...(customSchedule !== undefined ? { customSchedule } : {}),
            totalAnnualAmount: Number(e?.totalAnnualAmount ?? 0),
            isDefault: (e?.isDefault === true || (e?.isDefault as any) === 1),
            schoolYear: e?.schoolYear,
            createdAt: e?.created_at ?? e?.createdAt,
            updatedAt: e?.updated_at ?? e?.updatedAt,
        };
    }

    // Configs custom STRICTEMENT par année : plus de "tout si vide".
    // schoolYear absent/invalide → année courante (compat + warn).
    async getCustomConfigs(schoolYear?: string): Promise<ResultType> {
        try {
            await this.ensureRepositoriesInitialized();
            const { normalizeSchoolYear, schoolYearMatchValues } = await import("../lib/schoolYear");
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            if (schoolYear != null && String(schoolYear).trim() !== "" && !normalizeSchoolYear(schoolYear)) {
                console.warn(`[paymentService.getCustomConfigs] schoolYear invalide "${String(schoolYear).slice(0, 32)}" → année courante (compat)`);
            }
            const canon = await resolveTargetSchoolYear(schoolYear);
            const sys = schoolYearMatchValues(canon);
            const rows = await this.customConfigRepository.find({
                where: { schoolYear: In(sys) } as any,
                order: { schoolYear: "DESC", gradeId: "ASC" },
            }).catch(() => []);
            return {
                success: true,
                data: (rows ?? []).map((r) => this.toCustomConfigDTO(r)),
                message: "Configurations personnalisées récupérées",
                error: null
            };
        } catch (error) {
            console.error("Erreur lors de la récupération des configurations personnalisées:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des configurations",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Upsert scopé année (migration 180/181) : 1 ligne par (gradeId, schoolYear).
     * - gradeId entier requis (non-entier → VALIDATION renforcées) ; schoolYear explicite
     *   non-canon → VALIDATION (jamais de fallback silencieux sur valeur fournie).
     * - SAVE ÉCRASE TOUJOURS : chaque sauvegarde sans id = upsert qui écrase
     *   l'ancienne ligne en place (id préservé), jamais ALREADY_CONFIGURED.
     *   Le flag `overwrite` reste accepté en no-op pour compatibilité.
     *   Message distinguant create vs update (comme saveConfig : "mise à jour"
     *   si existant, "créée" sinon — toast/audit/support traçables).
     * - Édition par id : mise à jour directe de sa propre ligne.
     * - Coexistence normale↔custom : la config normale (MONTANTS) et la config
     *   personnalisée (ÉCHÉANCIER) coexistent par classe — aucune garde croisée.
     *   Contrainte UQ catchée → rejouée en upsert (jamais ALREADY_CONFIGURED ;
     *   schoolYear implicite re-résolue via resolveTargetSchoolYear, comme le try).
     */
    async saveCustomConfig(configData: any): Promise<ResultType> {
        try {
            await this.ensureRepositoriesInitialized();

            // Valider les données reçues
            if (!configData || configData.gradeId == null || !configData.name) {
                return {
                    success: false,
                    data: null,
                    message: "Données de configuration incomplètes",
                    error: "Missing required fields"
                };
            }
            const gradeId = Number(configData.gradeId);
            if (!Number.isInteger(gradeId)) {
                return { success: false, data: null, message: "gradeId invalide (entier requis)", error: "VALIDATION" };
            }
            const { normalizeSchoolYear } = await import("../lib/schoolYear");
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            let canonSY: string;
            const explicit = (configData as any)?.schoolYear ?? (configData as any)?.school_year;
            if (explicit != null && String(explicit).trim() !== "") {
                const norm = normalizeSchoolYear(explicit);
                if (!norm) {
                    return { success: false, data: null, message: "Année scolaire invalide (attendu YYYY-YYYY)", error: "VALIDATION" };
                }
                canonSY = norm;
            } else {
                canonSY = await resolveTargetSchoolYear(undefined);
            }
            // SAVE ÉCRASE TOUJOURS : le flag overwrite (s'il est fourni) est un
            // no-op accepté pour rétro-compat — chaque sauvegarde écrase.
            void ((configData as any)?.overwrite);
            const rawCustomId = (configData as any)?.id;
            const payloadCustomId = rawCustomId != null && String(rawCustomId).trim() !== "" && Number.isInteger(Number(rawCustomId))
                ? Number(rawCustomId) : undefined;

            // Édition de sa propre ligne (id connu) : mise à jour directe, jamais
            // ALREADY_CONFIGURED. Sans id (création) : gardes anti-doublon habituelles.
            let ownCustom: any = null;
            if (payloadCustomId != null) {
                try { ownCustom = await this.customConfigRepository.findOne({ where: { id: payloadCustomId } }).catch(() => null); } catch { ownCustom = null; }
            }

            const paymentType = ["monthly", "installments", "custom"].includes(String(configData.paymentType))
                ? String(configData.paymentType) : "monthly";

            const fields: any = {
                gradeId,
                name: String(configData.name).slice(0, 150),
                paymentType,
                schoolYear: canonSY,
                monthlyConfig: this.stringifyConfigBlock(configData.monthlyConfig),
                installmentConfig: this.stringifyConfigBlock(configData.installmentConfig),
                customSchedule: this.stringifyConfigBlock(configData.customSchedule),
                totalAnnualAmount: Number(configData.totalAnnualAmount) || 0,
                isDefault: configData.isDefault === true,
            };

            // Coexistence normale↔custom : la normale (MONTANTS) ne bloque jamais
            // la custom (ÉCHÉANCIER) — seul le doublon INTRA-table est refusé ci-dessous.

            // Upsert explicite par clé naturelle (gradeId, schoolYear canonique).
            // SAVE ÉCRASE TOUJOURS : existant même clé → update en place (id
            // préservé), jamais ALREADY_CONFIGURED.
            let existing: any = await this.customConfigRepository.findOne({ where: { gradeId, schoolYear: canonSY } }).catch(() => null);
            if (!existing && ownCustom) {
                existing = ownCustom;
            } else if (!existing && configData.id != null) {
                existing = await this.customConfigRepository.findOne({ where: { id: Number(configData.id) } }).catch(() => null);
            }
            let saved: any;
            const wasUpdate = !!existing;
            if (existing) {
                saved = await this.customConfigRepository.save({ ...existing, ...fields, id: existing.id });
            } else {
                saved = await this.customConfigRepository.save(this.customConfigRepository.create(fields));
            }
            const dto = this.toCustomConfigDTO(saved);
            console.log("Configuration personnalisée sauvegardée:", { id: dto.id, gradeId: dto.gradeId, schoolYear: dto.schoolYear });

            return {
                success: true,
                data: dto,
                message: wasUpdate
                    ? "Configuration personnalisée mise à jour avec succès"
                    : "Configuration personnalisée créée avec succès",
                error: null
            };
        } catch (error) {
            const raw = String((error as any)?.message ?? error ?? "");
            if (/UNIQUE|unique|SQLITE_CONSTRAINT/i.test(raw)) {
                // SAVE ÉCRASE TOUJOURS : rejouer en upsert plutôt que bloquer.
                // Course UQ (deux créations concurrentes même clé) → relire la
                // ligne gagnante et l'écraser en place (id préservé).
                try {
                    await this.ensureRepositoriesInitialized();
                    const { normalizeSchoolYear } = await import("../lib/schoolYear");
                    const { resolveTargetSchoolYear: resolveCustomRetry } = await import("../lib/yearGuard");
                    const gradeIdRetry = Number((configData as any)?.gradeId);
                    const explicitRetry = (configData as any)?.schoolYear ?? (configData as any)?.school_year;
                    let canonRetry: string | null;
                    if (explicitRetry != null && String(explicitRetry).trim() !== "") {
                        canonRetry = normalizeSchoolYear(explicitRetry);
                    } else {
                        // schoolYear implicite (absent du payload) : re-résoudre comme
                        // dans le try principal, au lieu du CONFLICT générique.
                        try { canonRetry = await resolveCustomRetry(undefined); } catch { canonRetry = null; }
                    }
                    if (Number.isInteger(gradeIdRetry) && canonRetry) {
                        const winner: any = await this.customConfigRepository.findOne({ where: { gradeId: gradeIdRetry, schoolYear: canonRetry } }).catch(() => null);
                        if (winner) {
                            const paymentTypeRetry = ["monthly", "installments", "custom"].includes(String((configData as any)?.paymentType))
                                ? String((configData as any)?.paymentType) : "monthly";
                            const retryFields: any = {
                                gradeId: gradeIdRetry,
                                name: String((configData as any)?.name).slice(0, 150),
                                paymentType: paymentTypeRetry,
                                schoolYear: canonRetry,
                                monthlyConfig: this.stringifyConfigBlock((configData as any)?.monthlyConfig),
                                installmentConfig: this.stringifyConfigBlock((configData as any)?.installmentConfig),
                                customSchedule: this.stringifyConfigBlock((configData as any)?.customSchedule),
                                totalAnnualAmount: Number((configData as any)?.totalAnnualAmount) || 0,
                                isDefault: (configData as any)?.isDefault === true,
                            };
                            const savedRetry: any = await this.customConfigRepository.save({ ...winner, ...retryFields, id: winner.id });
                            return { success: true, data: this.toCustomConfigDTO(savedRetry), message: "Configuration personnalisée mise à jour avec succès", error: null };
                        }
                    }
                } catch { /* repli générique ci-dessous */ }
                return { success: false, data: null, message: `Conflit d'unicité sur la configuration personnalisée (${raw.slice(0, 120)})`, error: raw.slice(0, 200) || "CONFLICT" };
            }
            console.error("Erreur lors de la sauvegarde de la configuration personnalisée:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la sauvegarde de la configuration",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Mensualités — échéances mensuelles par élève, données réelles uniquement, zéro mock.
     * Sources : paiements `tuition` existants (groupés par mois civil de `created_at`)
     * et/ou calendrier des tranches (`TrancheEntryEntity.startDate..endDate`).
     * - Univers des mois : mois couverts par les tranches si configurées, sinon mois
     *   observés dans les paiements (aucun mois inventé).
     * - Échéance attendue par élève : `PaymentConfigEntity.annualAmount / 12` du niveau
     *   (config canonique `schoolYear` d'abord, repli legacy tracé). Sans config :
     *   seules les lignes avec versement sont émises (montant = somme versée).
     * - Statut : 'payé' (versé >= attendu, ou versement sans config), 'partiel',
     *   'impayé' (mois planifié par les tranches, zéro versement).
     * - Scope année scolaire canonique (défaut année courante, anti fuite inter-années).
     * - Retourne `[]` valide si aucune donnée. Fail-closed : toute erreur => envelope
     *   `{ success: false }` (jamais dethrow vers l'IPC, jamais de données forgées).
     */
    async getMensualites(schoolYear?: string): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const { matchesSchoolYearValue } = await import("../lib/schoolYear");
            const canonSY = await resolveTargetSchoolYear(schoolYear);

            const students = await this.studentRepository.find({ relations: ["grade"] });
            const inYearStudents = students.filter((s: any) =>
                matchesSchoolYearValue((s as any)?.schoolYear, canonSY)
            );

            const allPayments = await this.paymentRepository.find({ relations: ["student"] });
            const payments = allPayments.filter((p: any) =>
                matchesSchoolYearValue((p as any)?.schoolYear, canonSY) &&
                (p as any)?.paymentType !== "inscription" &&
                (p as any)?.paymentType !== "reinscription"
            );

            // Configs annuelles par niveau (canon d'abord, repli legacy).
            const configs = await this.configRepository.find().catch(() => []);
            const configByClass = new Map<string, any>();
            for (const c of configs) {
                const key = String((c as any)?.classId ?? "");
                if (!key) continue;
                const prev = configByClass.get(key);
                if (!prev) { configByClass.set(key, c); continue; }
                const prevCanon = (prev as any)?.schoolYear === canonSY;
                const curCanon = (c as any)?.schoolYear === canonSY;
                if (curCanon && !prevCanon) configByClass.set(key, c);
            }
            if (configs.length > 0 && configByClass.size === 0) {
                console.warn(`[mensualites] configs présentes mais aucune rattachable (année ${canonSY})`);
            }

            // Mois planifiés par les tranches (startDate..endDate -> YYYY-MM).
            const scheduled = new Set<string>();
            try {
                const entries = await this.tranchEntryRepository.find();
                for (const e of entries) {
                    const rawS = (e as any)?.startDate;
                    const rawE = (e as any)?.endDate;
                    const s = rawS ? new Date(rawS) : null;
                    const en = rawE ? new Date(rawE) : null;
                    if (!s || !en || Number.isNaN(s.getTime()) || Number.isNaN(en.getTime()) || s > en) continue;
                    const cur = new Date(s.getFullYear(), s.getMonth(), 1);
                    const last = new Date(en.getFullYear(), en.getMonth(), 1);
                    while (cur <= last) {
                        scheduled.add(`${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}`);
                        cur.setMonth(cur.getMonth() + 1);
                    }
                }
            } catch (e) {
                console.warn("[mensualites] lecture tranches ignorée (best-effort):", e);
            }

            // Versements groupés par (élève, mois civil de created_at).
            const paidByKey = new Map<string, number>();
            const observed = new Set<string>();
            for (const p of payments) {
                const raw = (p as any)?.created_at;
                const d = raw ? new Date(raw) : null;
                if (!d || Number.isNaN(d.getTime())) continue;
                const mois = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
                const sid = Number((p as any)?.studentId ?? (p as any)?.student?.id);
                if (!Number.isFinite(sid)) continue;
                observed.add(mois);
                const key = `${sid}|${mois}`;
                paidByKey.set(key, (paidByKey.get(key) ?? 0) + (Number((p as any)?.amount ?? 0) || 0));
            }

            const monthsUniverse = (scheduled.size > 0 ? [...scheduled] : [...observed]).sort();

            const rows: MensualiteRow[] = [];
            for (const s of inYearStudents) {
                const sid = Number((s as any)?.id);
                if (!Number.isFinite(sid)) continue;
                const gradeId = (s as any)?.grade?.id != null ? String((s as any).grade.id) : null;
                const cfg = gradeId ? configByClass.get(gradeId) : null;
                const annual = Number((cfg as any)?.annualAmount ?? 0) || 0;
                const expected = annual > 0 ? Math.round((annual / 12) * 100) / 100 : 0;
                const fullName = [String((s as any)?.firstname ?? "").trim(), String((s as any)?.lastname ?? "").trim()].filter(Boolean).join(" ");
                const eleve = fullName || String((s as any)?.matricule ?? "").trim() || `Élève #${sid}`;
                for (const mois of monthsUniverse) {
                    const paid = paidByKey.get(`${sid}|${mois}`) ?? 0;
                    // Sans échéance attendue ni versement : aucun signal réel -> pas de ligne inventée.
                    if (expected <= 0 && paid <= 0) continue;
                    const statut: MensualiteRow["statut"] = expected > 0
                        ? (paid >= expected ? "payé" : paid > 0 ? "partiel" : "impayé")
                        : "payé";
                    rows.push({ mois, eleve, montant: expected > 0 ? expected : paid, statut });
                }
            }
            rows.sort((a, b) => a.mois.localeCompare(b.mois) || a.eleve.localeCompare(b.eleve));

            console.log(`[mensualites] année=${canonSY} élèves=${inYearStudents.length} paiements=${payments.length} mois=${monthsUniverse.length} lignes=${rows.length}`);
            return {
                success: true,
                data: rows,
                message: rows.length > 0 ? `${rows.length} mensualité(s) récupérée(s)` : "Aucune mensualité enregistrée",
                error: null
            };
        } catch (error) {
            console.error("[mensualites] erreur calcul:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors du calcul des mensualités",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Copie la configuration de paiement d'une classe source vers N classes cibles
     * en COPIE INTÉGRALE par défaut (prix inclus + config personnalisée),
     * intra-classe, année canonique ciblée.
     *
     * Contrat IPC : channel 'payment:copyConfigWithoutPrices' (nom historique
     * conservé pour rétro-compatibilité)
     * Payload : { sourceClassId, targetClassIds, overwrite?, resetPrices?,
     *   copyTranches?, copyFeeItems?, copyCustom?, schoolYear? }
     *
     * - Valide source != cibles ; grades existants (GradeEntity — même table que `grade:all`).
     * - Année : resolveTargetSchoolYear(payload.schoolYear) — année CIBLÉE, pas toujours
     *   la courante (must-fix vétéran) + contrôle yearGuard interne (requireYearWritable,
     *   fail-closed si année clôturée). Le handler IPC ajoute déjà requireYearWrite.
     * - Config source : findOne { classId, schoolYear: canon } ?? fallback legacy
     *   { classId } (tracé warn, cf. getPaymentsByStudent/computeBalance).
     * - Si !source → error EMPTY_SOURCE.
     * - Champs copiés : allowScholarship, scholarshipPercentages, scholarshipCriteria
     *   + PRIX : annualAmount, inscriptionFee, reInscriptionFee (copiés par défaut ;
     *   resetPrices=true opt-in pour l'ancien mode reset à 0).
     *   schoolYear = année canonique ciblée, level = grade.level cible (jamais écrasés
     *   par la source), classId/className = cible.
     * - resetPrices=true : annualAmount=0, inscriptionFee=0, reInscriptionFee=0,
     *   TranchConfig.amount=0, FeeItem.amount=0. Reset id/remote_id=null.
     *   resetPrices=false (défaut) : tous les montants source sont recopiés à
     *   l'identique (config, tranches, fee_items).
     * - Cible déjà configurée et !overwrite → error ALREADY_CONFIGURED (abort, rien écrit).
     *   Pré-contrôle en STRICT CANON (findOne { classId, schoolYear: canon } uniquement —
     *   pas de fallback legacy pour les cibles ; fallback legacy UNIQUEMENT source).
     * - Règle no-DELETE : elle ne vise que payments/cash (append-only comptable).
     *   Les tables de CONFIG (tranche_config/tranche_entry) utilisent un rebuild par
     *   delete()+recreate en cas d'overwrite=true — documenté ici, audité (audit IPC
     *   payment:copyConfigWithoutPrices + warn tracé ci-dessous), jamais de delete sur
     *   payments/cash/scholarships.
     * - Idempotent : sans overwrite, le rejeu retourne ALREADY_CONFIGURED sans dupliquer
     *   (configs upsertées, fee_items skip sur name|gradeId, tranches skip si annual cible
     *   existant, customs skip si (gradeId, schoolYear) cible existant) ;
     *   avec overwrite, le rebuild est déterministe (pas d'empilement).
     * - copyTranches (défaut true) : duplique PaymentAnnualConfig source → cible
     *   (OneToOne : cible avec annual existant → skip si !overwrite, rebuild si
     *   overwrite). Montants recopiés sauf resetPrices=true (→ 0).
     * - copyFeeItems (défaut true) : duplique fee_items gradeId=source → gradeId=target,
     *   idempotence name|gradeId (skip si !overwrite, reset/recopie si overwrite).
     *   Montants recopiés sauf resetPrices=true (→ 0).
     * - copyCustom (défaut true) : duplique custom_payment_configs gradeId=source →
     *   gradeId=cible même année canon (monthly/installment/custom schedules,
     *   imputation, priorité/isDefault, totalAnnualAmount). Idempotence UQ
     *   (gradeId, schoolYear) : skip si !overwrite, écrasement en place (id
     *   préservé) si overwrite.
     * - Ne touche JAMAIS payments/scholarships (aucun read/write sur ces tables).
     * - Tout en une seule ds.transaction (atomicité).
     * - Rétro-compat : anciens appels sans flags (ni resetPrices ni copy*) =
     *   copie totale désormais (prix + tranches + frais + custom).
     */
    async copyConfigWithoutPrices(params: {
        sourceClassId: string;
        targetClassIds: string[];
        overwrite?: boolean;
        resetPrices?: boolean;
        copyTranches?: boolean;
        copyFeeItems?: boolean;
        copyCustom?: boolean;
        schoolYear?: string;
    }): Promise<IPaymentServiceResponse> {
        try {
            await this.ensureRepositoriesInitialized();
            const ds = AppDataSource.getInstance();
            const src = String((params as any)?.sourceClassId ?? "").trim();
            const rawTargets: any[] = Array.isArray((params as any)?.targetClassIds)
                ? (params as any).targetClassIds
                : [];
            const targets = [...new Set(
                rawTargets.map((t: any) => String(t ?? "").trim()).filter((s: string) => s.length > 0)
            )];
            const overwrite = (params as any)?.overwrite === true;
            // COPIE INTÉGRALE par défaut : prix inclus, tranches/frais/custom
            // copiés sauf refus explicite. resetPrices=true opt-in restaure
            // l'ancien mode "sans prix". Cf. yearService.cloneYearConfigs.
            const resetPrices = (params as any)?.resetPrices === true;
            const copyTranches = (params as any)?.copyTranches !== false;
            const copyFeeItems = (params as any)?.copyFeeItems !== false;
            const copyCustom = (params as any)?.copyCustom !== false;

            if (!src) {
                return { success: false, data: null, message: "Classe source manquante (sourceClassId requis)", error: "VALIDATION" };
            }
            if (!targets.length) {
                return { success: false, data: null, message: "Aucune classe cible (targetClassIds vide)", error: "VALIDATION" };
            }
            if (targets.includes(src)) {
                return { success: false, data: null, message: "La source ne peut pas être sa propre cible", error: "VALIDATION" };
            }

            const { resolveTargetSchoolYear, findYearBySchoolYear } = await import("../lib/yearGuard");
            // Année CIBLÉE (payload.schoolYear si fournie, sinon courante) — pas toujours courante.
            const canon = await resolveTargetSchoolYear((params as any)?.schoolYear);
            // Contrôle yearGuard interne (fail-closed si année CIBLE clôturée).
            // Note : on ne réplique pas ici le verrou global "aucune année ouverte"
            // (porté par le guard IPC requireYearWrite) afin de rester testable en
            // service direct avec YearRepartition vide/mockée ; seule une cible
            // explicitement `closed` bloque.
            try {
                const targetYear = await findYearBySchoolYear(canon);
                if ((targetYear as any)?.status === "closed") {
                    const { YearClosedError } = await import("../lib/yearGuard");
                    throw new YearClosedError(canon);
                }
            } catch (yw: any) {
                const raw = String(yw?.message ?? "");
                if (/YEAR_CLOSED/.test(raw)) return { success: false, data: null, message: raw, error: "YEAR_CLOSED" };
                throw yw;
            }

            return await ds.transaction(async (manager) => {
                const { GradeEntity } = await import("../entities/grade");
                const { FeeItemEntity } = await import("../entities/accounting");
                const { matchesSchoolYearValue: matchesSY } = await import("../lib/schoolYear");
                const gradeRepo = manager.getRepository(GradeEntity);
                const cfgRepo = manager.getRepository(PaymentConfigEntity);
                const annualRepo = manager.getRepository(PaymentAnnualConfigEntity);
                const tranchRepo = manager.getRepository(TranchConfigEntity);
                const entryRepo = manager.getRepository(TrancheEntryEntity);
                const feeRepo = manager.getRepository(FeeItemEntity as any);

                // Grades existants — même table que le canal `grade:all`
                // (gradeService.getGrades → repository GradeEntity).
                const grades: any[] = await gradeRepo.find().catch(() => []);
                const gradeById = new Map<string, any>(
                    (grades ?? []).filter((g: any) => g?.id != null).map((g: any) => [String(g.id), g])
                );
                const sourceGrade = gradeById.get(src);
                if (!sourceGrade) {
                    return { success: false, data: null, message: `Classe source introuvable (id=${src})`, error: "GRADE_NOT_FOUND" };
                }
                const missing = targets.filter((t) => !gradeById.has(t));
                if (missing.length) {
                    return { success: false, data: null, message: `Classe(s) cible(s) introuvable(s) : ${missing.join(", ")}`, error: "GRADE_NOT_FOUND" };
                }

                // Config source : canon d'abord, fallback legacy explicite (tracé).
                let source: any = await cfgRepo.findOne({ where: { classId: src, schoolYear: canon } as any }).catch(() => null);
                if (!source) {
                    const legacy = await cfgRepo.findOne({ where: { classId: src } as any }).catch(() => null);
                    if (legacy) {
                        console.warn(`[copyConfigWithoutPrices] fallback config legacy sans schoolYear (classId=${src}) → année ${canon}. Configurer payment_configs.schoolYear=${canon}.`);
                        source = legacy;
                    }
                }
                if (!source) {
                    return { success: false, data: null, message: `Aucune configuration source (classe ${src}, année ${canon})`, error: "EMPTY_SOURCE" };
                }

                // Pré-contrôle overwrite : aucune écriture partielle (transaction abort).
                // STRICT CANON pour les cibles (pas de fallback legacy — must-fix vétéran) :
                // seule une config { classId, schoolYear: canon } bloque ; les lignes legacy
                // sans schoolYear ne sont PAS considérées comme configurées (à migrer).
                // Fallback legacy UNIQUEMENT pour la source (ci-dessus).
                const blocked: string[] = [];
                const existingByTarget = new Map<string, any>();
                for (const t of targets) {
                    const existing: any = await cfgRepo.findOne({ where: { classId: t, schoolYear: canon } as any }).catch(() => null);
                    if (existing) {
                        existingByTarget.set(t, existing);
                        if (!overwrite) blocked.push(t);
                    }
                }
                if (blocked.length) {
                    return { success: false, data: { blocked, schoolYear: canon }, message: `Classe(s) déjà configurée(s) : ${blocked.join(", ")} (overwrite=false)`, error: "ALREADY_CONFIGURED" };
                }

                // Annual source (tranches) : grade source + année canon, repli legacy.
                let sourceAnnual: any = null;
                let allAnnuals: any[] = [];
                if (copyTranches) {
                    allAnnuals = await annualRepo.find({ relations: { tranches: { entries: true }, grade: true } }).catch(() => []);
                    const gidOf = (a: any): number => Number(a?.grade?.id ?? (a as any)?.gradeId ?? NaN);
                    sourceAnnual = (allAnnuals ?? []).find((a: any) => gidOf(a) === Number(src) && (a as any)?.schoolYear === canon)
                        ?? (allAnnuals ?? []).find((a: any) => gidOf(a) === Number(src) && !(a as any)?.schoolYear)
                        ?? (allAnnuals ?? []).find((a: any) => gidOf(a) === Number(src))
                        ?? null;
                    if (sourceAnnual && !(sourceAnnual as any)?.schoolYear) {
                        console.warn(`[copyConfigWithoutPrices] annual source legacy sans schoolYear (grade=${src}) → année ${canon}.`);
                    }
                }

                // Fee items source : gradeId=source, scope année canon (legacy inclus).
                let sourceFees: any[] = [];
                if (copyFeeItems) {
                    const rows: any[] = await feeRepo.find({ where: { gradeId: Number(src) } as any }).catch(() => []);
                    sourceFees = (rows ?? []).filter((it: any) => matchesSY((it as any)?.schoolYear, canon));
                }

                // Config personnalisée source (ÉCHÉANCIER) : gradeId=source, année
                // canon, repli legacy sans schoolYear (tracé, comme la config normale).
                let sourceCustom: any = null;
                if (copyCustom) {
                    try {
                        const { CustomPaymentConfigEntity } = await import("../entities/customPaymentConfig");
                        const customRepo = manager.getRepository(CustomPaymentConfigEntity as any);
                        sourceCustom = await customRepo.findOne({ where: { gradeId: Number(src), schoolYear: canon } as any }).catch(() => null);
                        if (!sourceCustom) {
                            const allCustoms: any[] = await customRepo.find({ where: { gradeId: Number(src) } as any }).catch(() => []);
                            sourceCustom = (allCustoms ?? []).find((c: any) => matchesSY((c as any)?.schoolYear, canon)) ?? null;
                            if (sourceCustom && !(sourceCustom as any)?.schoolYear) {
                                console.warn(`[copyConfigWithoutPrices] custom source legacy sans schoolYear (grade=${src}) → année ${canon}.`);
                            }
                        }
                    } catch { sourceCustom = null; }
                }

                const copied: string[] = [];
                let copiedTranches = 0;
                let copiedFeeItems = 0;
                let copiedCustomConfigs = 0;
                let skippedTranches = 0;
                let skippedFeeItems = 0;
                let skippedCustomConfigs = 0;

                for (const t of targets) {
                    const targetGrade: any = gradeById.get(t);
                    const existing = existingByTarget.get(t) ?? null;

                    // Upsert config — COPIE INTÉGRALE par défaut (prix source
                    // recopiés), resetPrices=true → prix à 0 (ancien mode).
                    // Bourse copiée, année/niveau cibles.
                    const base: any = {
                        classId: t,
                        className: String(targetGrade?.name ?? t),
                        schoolYear: canon,
                        level: (targetGrade?.level ?? null) as any,
                        annualAmount: resetPrices ? 0 : (Number((source as any)?.annualAmount) || 0),
                        inscriptionFee: resetPrices ? 0 : (Number((source as any)?.inscriptionFee) || 0),
                        reInscriptionFee: resetPrices ? 0 : (Number((source as any)?.reInscriptionFee) || 0),
                        allowScholarship: Boolean((source as any)?.allowScholarship),
                        scholarshipPercentages: Array.isArray((source as any)?.scholarshipPercentages)
                            ? [...(source as any).scholarshipPercentages]
                            : [],
                        scholarshipCriteria: (source as any)?.scholarshipCriteria ?? "",
                        remote_id: null,
                    };
                    let savedCfg: any;
                    if (existing) {
                        Object.assign(existing, base);
                        savedCfg = await cfgRepo.save(existing);
                    } else {
                        savedCfg = await cfgRepo.save(cfgRepo.create(base as any));
                    }
                    void savedCfg;

                    // Tranches : OneToOne — cible déjà dotée → skip (!overwrite) / rebuild (overwrite).
                    // NOTE no-DELETE (must-fix vétéran) : la règle append-only ne vise que
                    // payments/cash (contre-écritures, jamais de DELETE). Les tables de CONFIG
                    // (tranche_config/tranche_entry) sont versionnées par rebuild : en overwrite,
                    // les anciennes tranches/entries de la cible sont supprimées puis recréées
                    // (déterministe, idempotent au retry — pas d'empilement ; montants selon
                    // resetPrices). Audit IPC payment:copyConfigWithoutPrices + warn ci-dessous
                    // pour traçabilité.
                    if (copyTranches && sourceAnnual) {
                        const gidOf = (a: any): number => Number(a?.grade?.id ?? (a as any)?.gradeId ?? NaN);
                        let targetAnnual: any = (allAnnuals ?? []).find((a: any) => gidOf(a) === Number(t) && (a as any)?.schoolYear === canon)
                            ?? (allAnnuals ?? []).find((a: any) => gidOf(a) === Number(t) && matchesSY((a as any)?.schoolYear, canon));
                        if (targetAnnual && !overwrite) {
                            skippedTranches++;
                        } else {
                            if (targetAnnual && overwrite) {
                                console.warn(`[copyConfigWithoutPrices] rebuild tranches cible ${t} (overwrite, année ${canon}) : delete+recreate config uniquement, jamais payments/cash.`);
                                for (const tr of (targetAnnual.tranches ?? [])) {
                                    for (const e of (tr.entries ?? [])) {
                                        if ((e as any)?.id != null) await entryRepo.delete((e as any).id).catch(() => null);
                                    }
                                    if ((tr as any)?.id != null) await tranchRepo.delete((tr as any).id).catch(() => null);
                                }
                                targetAnnual.trancheCount = Number((sourceAnnual as any)?.trancheCount ?? (sourceAnnual.tranches ?? []).length ?? 0);
                                targetAnnual.schoolYear = canon;
                                targetAnnual = await annualRepo.save(targetAnnual);
                            } else {
                                targetAnnual = await annualRepo.save(annualRepo.create({
                                    grade: targetGrade,
                                    trancheCount: Number((sourceAnnual as any)?.trancheCount ?? (sourceAnnual.tranches ?? []).length ?? 0),
                                    schoolYear: canon,
                                    remote_id: null,
                                } as any));
                                (allAnnuals ?? []).push(targetAnnual);
                            }
                            for (const [tri, tr] of ((sourceAnnual.tranches ?? []) as any[]).entries()) {
                                const savedTranch: any = await tranchRepo.save(tranchRepo.create({
                                    tranchName: (tr as any)?.tranchName,
                                    tranchMonthCount: (tr as any)?.tranchMonthCount,
                                    amount: resetPrices ? 0 : (Number((tr as any)?.amount) || 0),
                                    schoolYear: canon,
                                    position: Number((tr as any)?.position ?? tri),
                                    paymentAnnualConfig: targetAnnual,
                                    remote_id: null,
                                } as any));
                                copiedTranches++;
                                for (const e of (tr.entries ?? [])) {
                                    await entryRepo.save(entryRepo.create({
                                        startDate: (e as any)?.startDate,
                                        endDate: (e as any)?.endDate,
                                        tranchConfig: savedTranch,
                                        remote_id: null,
                                    } as any));
                                }
                            }
                        }
                    }

                    // Fee items : name|gradeId idempotent — skip (!overwrite) / recopie (overwrite).
                    // Montants recopiés sauf resetPrices=true (→ 0).
                    if (copyFeeItems && sourceFees.length) {
                        const existingFees: any[] = await feeRepo.find({ where: { gradeId: Number(t) } as any }).catch(() => []);
                        const scoped = (existingFees ?? []).filter((it: any) => matchesSY((it as any)?.schoolYear, canon));
                        const byKey = new Map<string, any>(
                            scoped.map((it: any) => [`${String((it as any)?.name ?? "")}|${Number(t)}`, it])
                        );
                        for (const it of sourceFees) {
                            const key = `${String((it as any)?.name ?? "")}|${Number(t)}`;
                            const found = byKey.get(key);
                            const srcFeeAmount = resetPrices ? 0 : (Number((it as any)?.amount) || 0);
                            if (found && !overwrite) { skippedFeeItems++; continue; }
                            if (found && overwrite) {
                                found.amount = srcFeeAmount;
                                found.schoolYear = canon;
                                await feeRepo.save(found);
                                copiedFeeItems++;
                                continue;
                            }
                            await feeRepo.save(feeRepo.create({
                                name: (it as any)?.name,
                                category: (it as any)?.category ?? null,
                                currency: (it as any)?.currency ?? null,
                                gradeId: Number(t),
                                schoolYear: canon,
                                amount: srcFeeAmount,
                                position: Number((it as any)?.position ?? 0),
                                isActive: (it as any)?.isActive ?? true,
                                remote_id: null,
                            } as any));
                            byKey.set(key, { name: (it as any)?.name });
                            copiedFeeItems++;
                        }
                    }

                    // Config personnalisée (ÉCHÉANCIER) : UQ (gradeId, schoolYear) —
                    // skip si cible déjà dotée et !overwrite, écrasement en place
                    // (id préservé) si overwrite, création sinon. Schedules,
                    // imputation, priorité/isDefault et totalAnnualAmount recopiés.
                    if (copyCustom && sourceCustom) {
                        try {
                            const { CustomPaymentConfigEntity } = await import("../entities/customPaymentConfig");
                            const customRepo = manager.getRepository(CustomPaymentConfigEntity as any);
                            const targetCustom: any = await customRepo.findOne({ where: { gradeId: Number(t), schoolYear: canon } as any }).catch(() => null);
                            if (targetCustom && !overwrite) {
                                skippedCustomConfigs++;
                            } else if (targetCustom && overwrite) {
                                Object.assign(targetCustom, {
                                    name: (sourceCustom as any)?.name,
                                    paymentType: (sourceCustom as any)?.paymentType ?? "monthly",
                                    monthlyConfig: (sourceCustom as any)?.monthlyConfig ?? null,
                                    installmentConfig: (sourceCustom as any)?.installmentConfig ?? null,
                                    customSchedule: (sourceCustom as any)?.customSchedule ?? null,
                                    totalAnnualAmount: (sourceCustom as any)?.totalAnnualAmount ?? 0,
                                    isDefault: (sourceCustom as any)?.isDefault ?? false,
                                    schoolYear: canon,
                                    remote_id: null,
                                });
                                await customRepo.save(targetCustom);
                                copiedCustomConfigs++;
                            } else {
                                const { id: _cid, remote_id: _crid, created_at: _cc, updated_at: _cu, ...restCustom } = (sourceCustom as any) ?? {};
                                void _cid; void _crid; void _cc; void _cu;
                                await customRepo.save(customRepo.create({
                                    ...restCustom,
                                    gradeId: Number(t),
                                    schoolYear: canon,
                                    remote_id: null,
                                } as any));
                                copiedCustomConfigs++;
                            }
                        } catch (e) {
                            console.warn(`[copyConfigWithoutPrices] custom cible ${t} ignorée (best-effort):`, e);
                        }
                    }

                    copied.push(t);
                }

                // NOTE : payments/scholarships jamais copiés (aucun accès à ces tables ici).
                return {
                    success: true,
                    data: {
                        schoolYear: canon,
                        sourceClassId: src,
                        targets: copied,
                        copiedConfigs: copied.length,
                        copiedTranches,
                        copiedFeeItems,
                        copiedCustomConfigs,
                        skippedTranches,
                        skippedFeeItems,
                        skippedCustomConfigs,
                        resetPrices,
                    },
                    message: resetPrices
                        ? `Configuration copiée (sans prix) ${src} → ${copied.join(", ")} (${canon})`
                        : `Configuration copiée (intégrale, prix inclus) ${src} → ${copied.join(", ")} (${canon})`,
                    error: null
                };
            });
        } catch (error) {
            console.error("Erreur lors de la copie de configuration (sans prix):", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la copie de la configuration",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    async deleteCustomConfig(configId: number): Promise<ResultType> {
        try {
            await this.ensureRepositoriesInitialized();

            const existing = await this.customConfigRepository.findOne({ where: { id: Number(configId) } }).catch(() => null);
            if (!existing) {
                return {
                    success: false,
                    data: null,
                    message: "Configuration non trouvée",
                    error: "Configuration with id " + configId + " not found"
                };
            }
            await this.customConfigRepository.remove(existing);
            console.log("Configuration personnalisée supprimée:", configId);
            return {
                success: true,
                data: null,
                message: "Configuration personnalisée supprimée",
                error: null
            };
        } catch (error) {
            console.error("Erreur lors de la suppression de la configuration personnalisée:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la suppression",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }
}
