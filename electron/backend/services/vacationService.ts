import { Repository } from "typeorm";
import { VacationEntity } from "../entities/vacation";
import { AppDataSource } from "../../data-source";
import { ResultType } from "./paymentService";
import { IsNull } from "typeorm";
import { 
    Vacation, 
    VacationCreateInput, 
    VacationStatus 
} from "../types/vacation";

export class VacationService {
    private vacationRepository: Repository<VacationEntity>;

    constructor() {
        this.vacationRepository = AppDataSource.getInstance().getRepository(VacationEntity);
    }

    /** Année canonique sept-août d'une date de congé (dérivé sans migration). */
    private vacationYearOf(d: unknown): string | null {
        if (d == null || d === "") return null;
        const ref = d instanceof Date ? d : new Date(String(d));
        if (Number.isNaN(ref.getTime())) return null;
        const y = ref.getFullYear();
        const mo = ref.getMonth();
        return mo >= 8 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
    }

    private async strictSY(explicit?: unknown, context = "vacation"): Promise<string> {
        const { resolveStrictSchoolYear } = await import("../lib/yearGuard");
        return resolveStrictSchoolYear(explicit, context);
    }

    async createVacation(data: VacationCreateInput & { schoolYear?: string }): Promise<ResultType<Vacation>> {
        try {
            console.log("=== Service - createVacation - Données reçues ===", data);

            // STRICT : l'année dérive de startDate ; schoolYear explicite doit matcher, sinon VALIDATION.
            const derived = this.vacationYearOf((data as any)?.startDate);
            let sy: string;
            try {
                const explicit = (data as any)?.schoolYear ?? (data as any)?.school_year;
                if (explicit != null && String(explicit).trim() !== "") {
                    sy = await this.strictSY(explicit, "vacation:create");
                    if (derived && derived !== sy) {
                        return { success: false, data: null, message: `Dates hors année scolaire ${sy}`, error: "VALIDATION" };
                    }
                } else {
                    sy = await this.strictSY(derived ?? undefined, "vacation:create");
                }
            } catch (e) {
                return { success: false, data: null, message: e instanceof Error ? e.message : "Année scolaire invalide", error: "VALIDATION" };
            }
            try {
                const { requireYearWritable } = await import("../lib/yearGuard");
                await requireYearWritable({ schoolYear: sy });
            } catch (e) {
                return { success: false, data: null, message: e instanceof Error ? e.message : "Année clôturée", error: e instanceof Error ? e.message : "YEAR_CLOSED" };
            }

            const vacation = this.vacationRepository.create({
                startDate: data.startDate,
                endDate: data.endDate,
                reason: data.reason,
                status: 'pending',
                student: data.studentId ? { id: data.studentId } : undefined,
                professor: data.professorId ? { id: data.professorId } : undefined
            });

            console.log("=== Service - createVacation - Entité créée ===", vacation);

            const saved = await this.vacationRepository.save(vacation);
            console.log("=== Service - createVacation - Sauvegarde effectuée ===", saved);

            const result = await this.vacationRepository.findOne({
                where: { id: saved.id },
                relations: ['student', 'student.grade', 'professor', 'professor.teaching']
            });

            return {
                success: true,
                data: result,
                message: "Congé créé avec succès",
                error: null
            };
        } catch (error) {
            console.error("=== Service - createVacation - Erreur ===", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la création du congé",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    async getVacationsByStudent(studentId: number): Promise<ResultType<Vacation[]>> {
        try {
            const vacations = await this.vacationRepository.find({
                where: { 
                    student: { id: studentId },
                    professor: IsNull()
                },
                relations: ['student']
            });

            return {
                success: true,
                data: vacations,
                message: "Congés récupérés avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des congés",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    async getVacationsByProfessor(professorId?: number | { professorId?: number; schoolYear?: string }, schoolYear?: string): Promise<ResultType<Vacation[]>> {
        try {
            // Compat : getVacationsByProfessor(professorId) | (professorId, schoolYear) | ({ professorId, schoolYear }).
            let pid: number | undefined;
            let rawSY: unknown = schoolYear;
            if (professorId != null && typeof professorId === "object") {
                pid = (professorId as any)?.professorId ?? (professorId as any)?.id ?? undefined;
                rawSY = (professorId as any)?.schoolYear ?? schoolYear;
            } else {
                pid = professorId as number | undefined;
            }
            let sy: string;
            try {
                sy = await this.strictSY(rawSY, "vacation:getByProfessor");
            } catch (e) {
                return { success: false, data: null, message: e instanceof Error ? e.message : "Année scolaire invalide", error: "VALIDATION" };
            }
            const query = this.vacationRepository
                .createQueryBuilder('vacation')
                .leftJoinAndSelect('vacation.professor', 'professor')
                .where('vacation.student IS NULL')
                .orderBy('vacation.created_at', 'DESC');

            if (pid) {
                query.andWhere('professor.id = :professorId', { professorId: pid });
            }

            const vacations = await query.getMany();
            // STRICT : startDate→canon == année (année vide → []).
            const scoped = vacations.filter((v: any) => this.vacationYearOf(v?.startDate) === sy);

            return {
                success: true,
                data: scoped,
                message: `Congés récupérés avec succès (${sy})`,
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération des congés",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    async updateVacationStatus(id: number, status: VacationStatus, comment?: string, schoolYear?: string): Promise<ResultType<Vacation>> {
        try {
            const vacation = await this.vacationRepository.findOne({
                where: { id }
            });

            if (!vacation) {
                return {
                    success: false,
                    data: null,
                    message: "Congé non trouvé",
                    error: "NOT_FOUND"
                };
            }

            // STRICT : propage schoolYear — l'année du congé (startDate) fait foi ;
            // explicite fourni doit matcher, sinon VALIDATION ; écriture refusée si close.
            const derived = this.vacationYearOf((vacation as any)?.startDate);
            let sy: string;
            try {
                if (schoolYear != null && String(schoolYear).trim() !== "") {
                    sy = await this.strictSY(schoolYear, "vacation:updateStatus");
                    if (derived && derived !== sy) {
                        return { success: false, data: null, message: `Congé hors année scolaire ${sy}`, error: "VALIDATION" };
                    }
                } else {
                    sy = await this.strictSY(derived ?? undefined, "vacation:updateStatus");
                }
            } catch (e) {
                return { success: false, data: null, message: e instanceof Error ? e.message : "Année scolaire invalide", error: "VALIDATION" };
            }
            try {
                const { requireYearWritable } = await import("../lib/yearGuard");
                await requireYearWritable({ schoolYear: sy });
            } catch (e) {
                return { success: false, data: null, message: e instanceof Error ? e.message : "Année clôturée", error: e instanceof Error ? e.message : "YEAR_CLOSED" };
            }

            vacation.status = status;
            if (comment) vacation.comment = comment;

            const updated = await this.vacationRepository.save(vacation);

            return {
                success: true,
                data: updated,
                message: "Statut du congé mis à jour avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la mise à jour du statut",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    async deleteVacation(id: number, schoolYear?: string): Promise<ResultType<void>> {
        try {
            // STRICT : propage schoolYear — vérifie l'année du congé avant suppression.
            try {
                const target: any = await this.vacationRepository.findOne({ where: { id } }).catch(() => null);
                const derived = this.vacationYearOf((target as any)?.startDate);
                let sy: string;
                if (schoolYear != null && String(schoolYear).trim() !== "") {
                    sy = await this.strictSY(schoolYear, "vacation:delete");
                    if (derived && derived !== sy) {
                        return { success: false, data: null, message: `Congé hors année scolaire ${sy}`, error: "VALIDATION" };
                    }
                } else {
                    sy = await this.strictSY(derived ?? undefined, "vacation:delete");
                }
                const { requireYearWritable } = await import("../lib/yearGuard");
                await requireYearWritable({ schoolYear: sy });
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                if (msg.startsWith("VALIDATION") || msg.includes("YEAR_CLOSED")) {
                    return { success: false, data: null, message: msg, error: msg.includes("YEAR_CLOSED") ? msg : "VALIDATION" };
                }
                // findOne illisible → fail-open lecture, mais garde écriture best-effort.
            }
            const result = await this.vacationRepository.delete(id);
            
            if (result.affected === 0) {
                return {
                    success: false,
                    data: null,
                    message: "Congé non trouvé",
                    error: "NOT_FOUND"
                };
            }

            return {
                success: true,
                data: null,
                message: "Congé supprimé avec succès",
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: "Erreur lors de la suppression",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    async getAllVacations(): Promise<ResultType<Vacation[]>> {
        try {
            const vacations = await this.vacationRepository.find({
                relations: ['student', 'professor'],
                order: { created_at: 'DESC' }
            });
            
            return {
                success: true,
                data: vacations,
                message: 'Congés récupérés avec succès',
                error: null
            };
        } catch (error) {
            return {
                success: false,
                data: null,
                message: 'Erreur lors de la récupération des congés',
                error: error instanceof Error ? error.message : 'Erreur inconnue'
            };
        }
    }
} 