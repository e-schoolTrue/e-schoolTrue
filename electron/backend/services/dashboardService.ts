import { AppDataSource } from "#electron/data-source";
import { logger } from "../utils/logger";
import { ResultType } from "#electron/command";
import { ProfessorEntity } from "../entities/professor";
import { GradeEntity } from "../entities/grade";
import { PaymentEntity } from "../entities/payment";
import { AbsenceEntity } from "../entities/absence";
import { ProfessorPaymentEntity } from "../entities/professorPayment";
import { IDashboardServiceResponse, IRecentPayment, IRecentAbsence, IProfessorRecentPayment, IAbsenceStats } from "../types/dashboard";
import { StudentService } from "./studentService";

/**
 * Helpers de dérivation d'année scolaire (données SANS colonne schoolYear).
 * - Paie profs : `month` civil "YYYY-MM" (mois de paie) → canon via règle sept-août ;
 *   repli `created_at` si mois absent/illisible.
 * - Absences : `date` du planning → canon via règle sept-août.
 * Comparaison STRICTE au canon (pas de fallback global) : année vide → 0 / [] / {}.
 */
function schoolYearOfCivilMonth(month: unknown, fallback: unknown): string | null {
    const m = month != null ? String(month).trim().slice(0, 7) : "";
    const parsed = /^(\d{4})-(\d{2})$/.exec(m);
    if (parsed) {
        const ref = new Date(Number(parsed[1]), Number(parsed[2]) - 1, 15);
        if (!Number.isNaN(ref.getTime())) {
            const y = ref.getFullYear();
            const mo = ref.getMonth();
            return mo >= 8 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
        }
    }
    return schoolYearOfDate(fallback);
}

function schoolYearOfDate(d: unknown): string | null {
    if (d == null || d === "") return null;
    const ref = d instanceof Date ? d : new Date(String(d));
    if (Number.isNaN(ref.getTime())) return null;
    const y = ref.getFullYear();
    const mo = ref.getMonth();
    return mo >= 8 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
}

export class DashboardService {
    /**
     * Verrou année scolaire : effectif TOUJOURS scopé (source unique StudentService).
     * - schoolYear absent/invalide → année courante (compat + warn côté StudentService).
     * - Filtre IN canon + civil (legacy '2026' matché) ; lignes sans année exclues (strict).
     */
    async getTotalStudents(schoolYear?: string): Promise<ResultType> {
        try {
            const studentService = new StudentService();
            const result = await studentService.getTotalStudents(schoolYear);
            return {
                success: result.success,
                data: result.data,
                message: result.message ?? "",
                error: result.error
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération du nombre total d'étudiants",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Verrou année scolaire : effectif profs = DISTINCT profs ayant ≥1 AFFECTATION
     * sur l'année (TeachingAssignmentEntity.schoolYear, migration 182).
     * - schoolYear absent/invalide → année courante (jamais global).
     * - Filtre STRICT IN (canon + civil legacy) ; affectations sans année exclues.
     * - Annuaire ProfessorEntity reste GLOBAL (vivier) : non compté ici.
     * → 0 en année vide tant qu'aucune réaffectation manuelle.
     */
    async getTotalProfessors(schoolYear?: string): Promise<ResultType> {
        try {
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const { schoolYearMatchValues } = await import("../lib/schoolYear");
            const sy = await resolveTargetSchoolYear(schoolYear);
            const sys = schoolYearMatchValues(sy);
            const dataSource = AppDataSource.getInstance();
            const professorRepo = dataSource.getRepository(ProfessorEntity);
            const rows: Array<{ count: string }> = await professorRepo
                .createQueryBuilder("professor")
                .select("COUNT(DISTINCT professor.id)", "count")
                .innerJoin(
                    "professor.teaching",
                    "teaching",
                    "teaching.schoolYear IN (:...sys)",
                    { sys }
                )
                .where("teaching.deleted_at IS NULL")
                .getRawMany();
            const count = Number(rows?.[0]?.count ?? 0) || 0;

            return {
                success: true,
                data: count,
                message: "Nombre total de professeurs récupéré avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération du nombre de professeurs",
                error: error instanceof Error ? error.message : "Unknown error"
            };
        }
    }

    /**
     * Total classes : RÉFÉRENTIEL partagé (GradeEntity sans schoolYear, configs
     * clonées par ailleurs) — reste volontairement GLOBAL, pas une donnée
     * intrinsèque d'inscription. Non scopé par année.
     */

    async getTotalClasses(): Promise<ResultType> {
        try {
            const dataSource = AppDataSource.getInstance();
            const gradeRepo = dataSource.getRepository(GradeEntity);
            const count = await gradeRepo.count();

            return {
                success: true,
                data: count,
                message: "Nombre total de classes récupéré avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération du nombre de classes",
                error: error instanceof Error ? error.message : "Unknown error"
            };
        }
    }

    /**
     * Verrou : paiements récents scopés sur l'année du login (tag "Cette année").
     * Anti-récidive orphelins (prod 2026-2027 SECONDAIRE supprimée : 7 paiements
     * orphelins affichés alors que le compteur élèves valait 0) : exige l'élève
     * joint vivant ET de la même année (filtre student.schoolYear en plus de
     * payment.schoolYear).
     * STRICT comme le compteur élèves (StudentService.getTotalStudents : IN
     * canon+civil, lignes sans année exclues) : paiements NULL/sans année, sans
     * élève, ou élève d'une autre année/sans année → exclus. La divergence NULL
     * historique (matchesSchoolYearValue null→true) est volontairement alignée
     * sur le strict (documenté ici).
     */
    async getRecentPayments(limit: number = 5, schoolYear?: string): Promise<ResultType> {
        try {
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
            const dataSource = AppDataSource.getInstance();
            const paymentRepo = dataSource.getRepository(PaymentEntity);
            const payments = await paymentRepo.find({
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

            const formattedPayments: IRecentPayment[] = scoped.map(payment => ({
                id: payment.id,
                studentName: `${payment.student.firstname} ${payment.student.lastname}`,
                amount: payment.amount,
                date: payment.created_at
            }));

            return {
                success: true,
                data: formattedPayments,
                message: "Paiements récents récupérés avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des paiements récents",
                error: error instanceof Error ? error.message : "Unknown error"
            };
        }
    }

    /** Verrou : courbe "Cette année" scopée sur l'année scolaire du login (pas 6 mois civils toutes années). */
    async getPaymentStats(schoolYear?: string): Promise<ResultType> {
        try {
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const { matchesSchoolYearValue, schoolYearMatchValues } = await import("../lib/schoolYear");
            const sy = await resolveTargetSchoolYear(schoolYear);
            const sys = schoolYearMatchValues(sy);
            const dataSource = AppDataSource.getInstance();
            const paymentRepo = dataSource.getRepository(PaymentEntity);
            
            const lastSixMonths = new Date();
            lastSixMonths.setMonth(lastSixMonths.getMonth() - 6);

            const payments = await paymentRepo
                .createQueryBuilder('payment')
                .where('payment.created_at >= :startDate', { startDate: lastSixMonths })
                .andWhere('payment.created_at <= :endDate', { endDate: new Date() })
                .andWhere('(payment.schoolYear IS NULL OR payment.schoolYear IN (:...sys))', { sys })
                .orderBy('payment.created_at', 'ASC')
                .getMany();
            // Filet mémoire (lignes legacy) : conserve ce qui matche le canon.
            const scoped = payments.filter((p: unknown) =>
                matchesSchoolYearValue((p as { schoolYear?: unknown })?.schoolYear, sy)
            );

            const monthlyPayments = scoped.reduce((acc: { [key: string]: number }, payment:any) => {
                    const month = new Date(payment.created_at).toLocaleString('fr-FR', { month: 'long' });
                acc[month] = (acc[month] || 0) + payment.amount;
                return acc;
            }, {});

            return {
                success: true,
                data: monthlyPayments,
                message: "Statistiques de paiement récupérées avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des statistiques de paiement",
                error: error instanceof Error ? error.message : "Unknown error"
            };
        }
    }

    /** Verrou : paies profs récentes scopées sur l'année (mois de paie → canon, repli created_at). */
    async getRecentProfessorPayments(limit: number = 5, schoolYear?: string): Promise<ResultType> {
        try {
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const sy = await resolveTargetSchoolYear(schoolYear);
            const dataSource = AppDataSource.getInstance();
            const professorPaymentRepo = dataSource.getRepository(ProfessorPaymentEntity);
            const payments = await professorPaymentRepo.find({
                relations: ['professor'],
                order: { created_at: 'DESC' },
                take: Math.max(limit * 3, limit + 10)
            });
            const scoped = payments.filter((p: unknown) => {
                const pay = p as { month?: unknown; created_at?: unknown; createdAt?: unknown };
                return schoolYearOfCivilMonth(pay?.month, pay?.created_at ?? pay?.createdAt) === sy;
            }).slice(0, limit);

            const formattedPayments: IProfessorRecentPayment[] = scoped.map(payment => ({
                id: payment.id,
                professorName: `${payment.professor.firstname} ${payment.professor.lastname}`,
                amount: payment.amount,
                date: payment.created_at || payment.createdAt
            }));

            return {
                success: true,
                data: formattedPayments,
                message: "Paiements profs récents récupérés avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des paiements profs récents",
                error: error instanceof Error ? error.message : "Unknown error"
            };
        }
    }

    /** Verrou : courbe paie profs "Cette année" (mois de paie → canon, repli created_at). Année vide → {}. */
    async getProfessorPaymentStats(schoolYear?: string): Promise<ResultType> {
        try {
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const sy = await resolveTargetSchoolYear(schoolYear);
            const dataSource = AppDataSource.getInstance();
            const professorPaymentRepo = dataSource.getRepository(ProfessorPaymentEntity);

            const lastSixMonths = new Date();
            lastSixMonths.setMonth(lastSixMonths.getMonth() - 6);

            const payments = await professorPaymentRepo
                .createQueryBuilder('payment')
                .where('payment.created_at >= :startDate', { startDate: lastSixMonths })
                .andWhere('payment.created_at <= :endDate', { endDate: new Date() })
                .orderBy('payment.created_at', 'ASC')
                .getMany();
            // Filet mémoire : ne conserve que les paies du mois de paie ∈ année.
            const scoped = payments.filter((p: unknown) => {
                const pay = p as { month?: unknown; created_at?: unknown; createdAt?: unknown };
                return schoolYearOfCivilMonth(pay?.month, pay?.created_at ?? pay?.createdAt) === sy;
            });

            const monthlyPayments = scoped.reduce((acc: { [key: string]: number }, payment:any) => {
                    const month = new Date(payment.created_at || payment.createdAt).toLocaleString('fr-FR', { month: 'long' });
                acc[month] = (acc[month] || 0) + payment.amount;
                return acc;
            }, {});

            return {
                success: true,
                data: monthlyPayments,
                message: "Statistiques de paiement profs récupérées avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des statistiques de paiement profs",
                error: error instanceof Error ? error.message : "Unknown error"
            };
        }
    }

    /** Verrou : absences récentes scopées sur l'année (date planning → canon). Année vide → []. */
    async getRecentAbsences(limit: number = 5, schoolYear?: string): Promise<ResultType> {
        try {
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const sy = await resolveTargetSchoolYear(schoolYear);
            const dataSource = AppDataSource.getInstance();
            const absenceRepo = dataSource.getRepository(AbsenceEntity);
            
            const absences = await absenceRepo
                .createQueryBuilder('absence')
                .leftJoinAndSelect('absence.student', 'student')
                .leftJoinAndSelect('absence.professor', 'professor')
                .leftJoinAndSelect('absence.grade', 'grade')
                .leftJoinAndSelect('absence.course', 'course')
                .orderBy('absence.date', 'DESC')
                .addOrderBy('absence.created_at', 'DESC')
                .take(Math.max(limit * 3, limit + 10))
                .getMany();
            // Filet mémoire : ne conserve que les absences datées de l'année.
            const scoped = absences
                .filter((a: unknown) => schoolYearOfDate((a as { date?: unknown })?.date) === sy)
                .slice(0, limit);

            const formattedAbsences: IRecentAbsence[] = scoped.map(absence => {
                const isProfessor = absence.type === 'PROFESSOR';
                const name = isProfessor
                    ? (absence.professor ? `${absence.professor.firstname} ${absence.professor.lastname}` : 'Professeur inconnu')
                    : (absence.student ? `${absence.student.firstname} ${absence.student.lastname}` : 'Inconnu');
                const className = absence.grade?.name || (absence.course?.name || (isProfessor ? 'Professeur' : 'N/A'));
                return {
                    id: absence.id,
                    studentName: name,
                    className: className,
                    date: absence.date,
                    absenceType: absence.absenceType,
                    justified: absence.justified,
                    type: absence.type
                } as IRecentAbsence;
            });

            return {
                success: true,
                data: formattedAbsences,
                message: "Absences récentes récupérées avec succès",
                error: null
            };
        } catch (error) {
            logger.error("Erreur getRecentAbsences:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des absences récentes",
                error: error instanceof Error ? error.message : "Unknown error"
            };
        }
    }

    /** Verrou : stats absences scopées sur l'année (date planning → canon). Année vide → { student: {}, professor: {} }. */
    async getAbsenceStats(schoolYear?: string): Promise<ResultType> {
        try {
            logger.debug('=== Service Dashboard - Début getAbsenceStats ===');
            const { resolveTargetSchoolYear } = await import("../lib/yearGuard");
            const sy = await resolveTargetSchoolYear(schoolYear);
            
            const dataSource = AppDataSource.getInstance();
            const absenceRepo = dataSource.getRepository(AbsenceEntity);
            
            const lastThreeMonths = new Date();
            lastThreeMonths.setMonth(lastThreeMonths.getMonth() - 3);
            lastThreeMonths.setHours(0,0,0,0);

            const absences = await absenceRepo
                .createQueryBuilder('absence')
                .leftJoinAndSelect('absence.grade', 'grade')
                .leftJoinAndSelect('absence.student', 'student')
                .leftJoinAndSelect('absence.professor', 'professor')
                .where('absence.date >= :startDate', { startDate: lastThreeMonths.toISOString().split('T')[0] })
                .andWhere('absence.date <= :endDate', { endDate: new Date().toISOString().split('T')[0] })
                .getMany();
            // Filet mémoire : ne conserve que les absences datées de l'année.
            const scoped = absences.filter((a: unknown) => schoolYearOfDate((a as { date?: unknown })?.date) === sy);

            logger.debug('Types des absences trouvées:', scoped.map((a:any) => a.type));

            const absenceStats: IAbsenceStats = { student: {}, professor: {} };

            scoped.forEach((absence:any) => {
                if (absence.type === 'STUDENT' && absence.grade?.name) {
                    const gradeName = absence.grade.name;
                    absenceStats.student[gradeName] = (absenceStats.student[gradeName] || 0) + 1;
                } else if (absence.type === 'PROFESSOR') {
                    if (absence.professor?.firstname || absence.professor?.lastname) {
                        const profName = `${absence.professor.firstname || ''} ${absence.professor.lastname || ''}`.trim() || `Prof #${absence.professor.id}`;
                        absenceStats.professor[profName] = (absenceStats.professor[profName] || 0) + 1;
                    } else {
                        absenceStats.professor['Professeurs'] = (absenceStats.professor['Professeurs'] || 0) + 1;
                    }
                }
            });

            logger.debug('Statistiques calculées:', absenceStats);

            return {
                success: true,
                data: absenceStats,
                message: "Statistiques d'absence récupérées avec succès",
                error: null
            };
        } catch (error) {
            logger.error("Erreur détaillée dans getAbsenceStats:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des statistiques d'absence",
                error: error instanceof Error ? error.message : "Unknown error"
            };
        }
    }

    /**
     * Agrégation dashboard — `schoolYear` OBLIGATOIRE côté contrat (défaut année
     * courante serveur, jamais global). Propagée à TOUS les compteurs intrinsèques ;
     * seul totalClasses reste global (référentiel partagé, cf. getTotalClasses).
     */
    async getStats(schoolYear?: string): Promise<IDashboardServiceResponse> {
        try {
            const [totalStudents, totalProfessors, totalClasses, recentPayments, recentProfessorPayments, recentAbsences] = 
                await Promise.all([
                    this.getTotalStudents(schoolYear),
                    this.getTotalProfessors(schoolYear),
                    this.getTotalClasses(),
                    this.getRecentPayments(5, schoolYear),
                    this.getRecentProfessorPayments(5, schoolYear),
                    this.getRecentAbsences(5, schoolYear)
                ]);

            return {
                success: true,
                data: {
                    stats: {
                        totalStudents: totalStudents.data || 0,
                        totalProfessors: totalProfessors.data || 0,
                        totalClasses: totalClasses.data || 0,
                        recentPayments: recentPayments.data || [],
                        recentProfessorPayments: recentProfessorPayments.data || [],
                        recentAbsences: recentAbsences.data || []
                    }
                },
                message: "Statistiques récupérées avec succès",
                error: null
            };
        } catch (error) {
            logger.error('Erreur lors de la récupération des statistiques:', error);
            return {
                success: false,
                data: {
                    stats: {
                        totalStudents: 0,
                        totalProfessors: 0,
                        totalClasses: 0,
                        recentPayments: [],
                        recentProfessorPayments: [],
                        recentAbsences: []
                    }
                },
                message: "Erreur lors de la récupération des statistiques",
                error: error instanceof Error ? error.message : "Unknown error"
            };
        }
    }
} 