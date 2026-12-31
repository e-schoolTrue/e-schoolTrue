import { Repository, In } from "typeorm";
import { AppDataSource } from "../../data-source";
import { GradeEntryEntity, CalculatedGradeEntity } from "../entities/gradeEntry";
import { ConfigNoteService } from "./note-config-service";
import {CourseEntity} from "../entities/course";
import {StudentEntity} from "../entities/students";
import { SchoolEntity } from "../entities/school";
import { TeachingAssignmentEntity } from "../entities/teaching";
import { ProfessorEntity } from "../entities/professor";
import { TEACHING_TYPE } from "../../command";

import { ResultType as CentralResultType } from "#electron/command";
type ResultType<T = any> = CentralResultType<T>;

interface SaveGradeEntryInput {
    studentId: number;
    courseId: number;
    categoryId: number;
    period: string;
    score: number;
    maxScore: number;
    label?: string;
    evaluationDate?: string;
    comment?: string;
}

interface GetGradesInput {
    studentId: number;
    courseId: number;
    period: string;
}

    interface BulkSaveGradesInput {
        studentId: number;
        courseId: number;
        period: string;
        schoolYear?: string;
        grades: Array<{
            categoryId: number;
            score: number;
            maxScore: number;
            label?: string;
            evaluationDate?: string;
            comment?: string;
        }>;
    }

import { levelOfGrade, normalizePeriodName, normalizeSchoolLevel, periodsForLevel } from "../lib/schoolLevel";

export class GradeEntryService {
    private gradeEntryRepository: Repository<GradeEntryEntity>;
    private calculatedGradeRepository: Repository<CalculatedGradeEntity>;
    private configNoteService: ConfigNoteService;

    constructor() {
        const dataSource = AppDataSource.getInstance();
        this.gradeEntryRepository = dataSource.getRepository(GradeEntryEntity);
        this.calculatedGradeRepository = dataSource.getRepository(CalculatedGradeEntity);
        this.configNoteService = new ConfigNoteService();
    }

    /**
     * Niveau de l'élève (grade.level, repli grade.type legacy).
     * Retourne null si élève/classe introuvable (appelants : fallback global).
     */
    private async resolveStudentLevel(studentId: number): Promise<string | null> {
        try {
            const ds = AppDataSource.getInstance();
            const student: any = await ds.getRepository(StudentEntity).findOne({
                where: { id: studentId },
                relations: ["grade"],
            });
            return levelOfGrade(student?.grade);
        } catch {
            return null;
        }
    }

    /** Niveau d'une classe + ses périodes canoniques (2 en secondaire, 3 sinon). */
    private async resolveGradePeriods(gradeId: number): Promise<{ level: string | null; periods: string[] }> {
        try {
            const ds = AppDataSource.getInstance();
            const { GradeEntity } = await import("../entities/grade");
            const grade: any = await ds.getRepository(GradeEntity).findOne({ where: { id: gradeId } });
            const level = levelOfGrade(grade);
            return { level, periods: periodsForLevel(level) };
        } catch {
            return { level: null, periods: periodsForLevel(null) };
        }
    }

    /**
     * Sauvegarde une note individuelle
     */
    async saveGradeEntry(input: SaveGradeEntryInput): Promise<ResultType<GradeEntryEntity>> {
        try {
            const entry = new GradeEntryEntity();
            entry.studentId = input.studentId;
            entry.courseId = input.courseId;
            entry.categoryId = input.categoryId;
            entry.period = normalizePeriodName(input.period) || input.period;
            entry.score = input.score;
            entry.maxScore = input.maxScore;
            entry.label = input.label || null;
            entry.evaluationDate = input.evaluationDate ? new Date(input.evaluationDate) : null;
            entry.comment = input.comment || null;

            const saved = await this.gradeEntryRepository.save(entry);

            // Invalider le cache
            await this.invalidateCalculatedGrade(input.studentId, input.courseId, normalizePeriodName(input.period) || input.period);

            return {
                success: true,
                data: saved,
                message: "Note enregistrée avec succès",
                error: null
            };
        } catch (error) {
            console.error("Erreur saveGradeEntry:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la sauvegarde",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Sauvegarde plusieurs notes pour une matière en une seule transaction
     */
    async bulkSaveGrades(input: BulkSaveGradesInput): Promise<ResultType<any>> {
        // STRICT par année (dérivé student.schoolYear). schoolYear absent → courante + warn ;
        // invalide → VALIDATION. Élève hors année → VALIDATION (écriture refusée).
        // period (Trimestre/Semestre) n'est JAMAIS une année.
        let sy: string;
        try {
            const { resolveStrictSchoolYear } = await import("../lib/yearGuard");
            sy = await resolveStrictSchoolYear((input as any)?.schoolYear, "gradeEntry:bulkSave");
        } catch (e) {
            return { success: false, data: null, message: e instanceof Error ? e.message : "Année scolaire invalide", error: "VALIDATION" };
        }
        try {
            const dsCheck = AppDataSource.getInstance();
            const st: any = await dsCheck.getRepository(StudentEntity).findOne({ where: { id: (input as any)?.studentId } }).catch(() => null);
            if (st) {
                const { matchesSchoolYearValue } = await import("../lib/schoolYear");
                if (!matchesSchoolYearValue((st as any)?.schoolYear, sy)) {
                    return { success: false, data: null, message: `Élève hors année scolaire ${sy}`, error: "VALIDATION" };
                }
            }
        } catch { /* best-effort */ }
        const queryRunner = AppDataSource.getInstance().createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();

        try {
            const { studentId, courseId, period: rawPeriod, grades } = input;
            const period = normalizePeriodName(rawPeriod) || rawPeriod;

            // Supprimer uniquement les catégories concernées par la sauvegarde
            // Les catégories non incluses conservent leurs anciennes valeurs
            const categoryIds = grades.map(g => g.categoryId);
            await queryRunner.manager.delete(GradeEntryEntity, {
                studentId,
                courseId,
                period,
                categoryId: In(categoryIds)
            });

            // Sauvegarder les nouvelles notes dans la transaction
            for (const grade of grades) {
                const entry = new GradeEntryEntity();
                entry.studentId = studentId;
                entry.courseId = courseId;
                entry.categoryId = grade.categoryId;
                entry.period = period;
                entry.score = grade.score;
                entry.maxScore = grade.maxScore;
                entry.label = grade.label || null;
                entry.evaluationDate = grade.evaluationDate ? new Date(grade.evaluationDate) : new Date();
                entry.comment = grade.comment || null;

                await queryRunner.manager.save(entry);
            }

            await queryRunner.commitTransaction();

            // Invalider le cache après commit réussi
            await this.invalidateCalculatedGrade(studentId, courseId, period);

            return {
                success: true,
                data: { savedCount: grades.length },
                message: `${grades.length} note(s) sauvegardée(s)`,
                error: null
            };
        } catch (error) {
            try {
                await queryRunner.rollbackTransaction();
            } catch (rollbackError) {
                console.error('Rollback error:', rollbackError);
            }
            console.error("Erreur bulkSaveGrades:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la sauvegarde en bloc",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * Calcule et sauvegarde automatiquement la moyenne d'un étudiant pour une matière
     * Basé sur les notes brutes existantes dans grade_entry
     */
    async recalculateStudentGrades(
        studentId: number,
        courseId: number,
        classId: number,
        schoolId: number,
        period: string
    ): Promise<ResultType<CalculatedGradeEntity>> {
        try {
            return await this.calculateAndCacheGrade(studentId, courseId, classId, schoolId, period);
        } catch (error) {
            console.error("Erreur recalculateStudentGrades:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors du recalcul des moyennes",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Récupère toutes les notes d'un élève pour une matière et une période
     * STRICT par année (dérivé student.schoolYear, sans migration).
     * schoolYear absent → année courante ; élève hors année → [] (année vide).
     */
    async getGradeEntries(input: GetGradesInput & { schoolYear?: string }, explicitYear?: string): Promise<ResultType<GradeEntryEntity[]>> {
        let sy: string;
        try {
            const { resolveStrictSchoolYear } = await import("../lib/yearGuard");
            sy = await resolveStrictSchoolYear(explicitYear ?? (input as any)?.schoolYear, "gradeEntry:get");
        } catch (e) {
            return { success: false, data: null, message: e instanceof Error ? e.message : "Année scolaire invalide", error: "VALIDATION" };
        }
        try {
            // Garde année : l'élève fait foi (donnée intrinsèque d'inscription).
            const { matchesSchoolYearValue } = await import("../lib/schoolYear");
            try {
                const ds = AppDataSource.getInstance();
                const st: any = await ds.getRepository(StudentEntity).findOne({ where: { id: (input as any)?.studentId } }).catch(() => null);
                if (st && !matchesSchoolYearValue((st as any)?.schoolYear, sy)) {
                    return { success: true, data: [], message: `Aucune note (élève hors année ${sy})`, error: null };
                }
            } catch { /* best-effort */ }
            const period = normalizePeriodName(input.period) || input.period;
            const entries = await this.gradeEntryRepository.find({
                where: {
                    studentId: input.studentId,
                    courseId: input.courseId,
                    period
                },
                order: {
                    categoryId: "ASC",
                    createdAt: "ASC"
                }
            });

            return {
                success: true,
                data: entries,
                message: "Notes récupérées",
                error: null
            };
        } catch (error) {
            console.error("Erreur getGradeEntries:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Calcule et met en cache la moyenne pour une matière
     */
    async calculateAndCacheGrade(
        studentId: number,
        courseId: number,
        classId: number,
        schoolId: number,
        period: string,
        schoolYear?: string
    ): Promise<ResultType<CalculatedGradeEntity>> {
        // STRICT année : schoolYear absent → courante + warn ; invalide → VALIDATION.
        // period (Trimestre/Semestre) n'est JAMAIS une année.
        if (schoolYear != null && String(schoolYear).trim() !== "") {
            try {
                const { resolveStrictSchoolYear } = await import("../lib/yearGuard");
                schoolYear = await resolveStrictSchoolYear(schoolYear, "gradeEntry:calculate");
            } catch (e) {
                return { success: false, data: null, message: e instanceof Error ? e.message : "Année scolaire invalide", error: "VALIDATION" };
            }
        }
        try {
            period = normalizePeriodName(period) || period;
            // Récupérer toutes les notes
            const entriesResult = await this.getGradeEntries({ studentId, courseId, period, ...(schoolYear ? { schoolYear } : {}) });
            console.log(`Nombre de notes récupérées: ${entriesResult.data?.length || 0}`);
            console.log(`Notes:`, entriesResult.data);

            if (!entriesResult.success || !entriesResult.data) {
                throw new Error("Impossible de récupérer les notes");
            }

            const entries = entriesResult.data;

            if (entries.length === 0) {
                console.log('Aucune note existante — pas de moyenne à enregistrer');
                return {
                    success: true,
                    data: { finalAverage: null },
                    message: "Aucune note à calculer",
                    error: null
                };
            }

            // Résolution matière+classe+niveau+période (étanche par niveau) :
            // le niveau de l'élève (grade.level) fait foi pour la config.
            // NOTE: subjectId: null → utilise la config de niveau classe, comme le fait le frontend
            const studentLevel = await this.resolveStudentLevel(studentId);
            const configResult = await this.configNoteService.getApplicableConfig({
                schoolId,
                classId,
                subjectId: null,
                level: studentLevel,
                period
            });

            if (!configResult.success || !configResult.data) {
                throw new Error("Aucune configuration de notation trouvée");
            }

            const config = configResult.data;

            // Grouper les notes par catégorie
            const gradesByCategory = new Map<number, Array<{ score: number; maxScore: number }>>();
            
            for (const entry of entries) {
                const existing = gradesByCategory.get(entry.categoryId) || [];
                existing.push({ score: entry.score, maxScore: entry.maxScore });
                gradesByCategory.set(entry.categoryId, existing);
            }

            // Vérifier la correspondance
            const configCategoryIds = new Set(config.categories.map((c: any) => c.id));
            const noteCategoryIds = Array.from(gradesByCategory.keys());
            // Séparer les catégories: notes de classe vs examens
            const classCategories: any[] = [];
            const examCategories: any[] = [];
            
            for (const category of config.categories) {
                if (category.isExam) {
                    examCategories.push(category);
                } else {
                    classCategories.push(category);
                }
            }

            // Calculer la moyenne de chaque catégorie et stocker les détails
            const categoryBreakdown: any = {};
            let totalWeightedValue = 0;
            let totalWeight = 0;

            // 1. Traiter les notes de classe (groupées)
            if (classCategories.length > 0) {
                const allClassNormalizedScores: number[] = [];
                
                for (const category of classCategories) {
                    const categoryGrades = gradesByCategory.get(category.id) || [];
                    
                    if (categoryGrades.length === 0) {
                        categoryBreakdown[category.id] = {
                            categoryName: category.name,
                            categoryCode: category.code,
                            average: 0,
                            weight: category.weight,
                            gradesCount: 0,
                            isExam: false
                        };
                        console.log(`Note de classe "${category.name}": Aucune note - ignorée`);
                        continue;
                    }

                    const normalizedScores = categoryGrades.map(g => {
                        if (config.normalizeScores) {
                            return (g.score / g.maxScore) * config.finalGradeBase;
                        }
                        return g.score;
                    });

                    const categoryAverage = normalizedScores.reduce((a, b) => a + b, 0) / normalizedScores.length;
                    
                    console.log(`Note de classe "${category.name}" (coef ${category.weight}):`, {
                        notes: categoryGrades,
                        notesNormalisees: normalizedScores,
                        moyenneCategorie: categoryAverage
                    });

                    categoryBreakdown[category.id] = {
                        categoryName: category.name,
                        categoryCode: category.code,
                        average: Math.round(categoryAverage * 100) / 100,
                        weight: category.weight,
                        gradesCount: categoryGrades.length,
                        grades: categoryGrades,
                        isExam: category.isExam || false
                    };

                    allClassNormalizedScores.push(categoryAverage);
                }

                if (allClassNormalizedScores.length > 0) {
                    const classGlobalAverage = allClassNormalizedScores.reduce((a, b) => a + b, 0) / allClassNormalizedScores.length;
                    const classCoefficient = 1;
                    const classWeightedValue = classGlobalAverage * classCoefficient;
                    
                    console.log(`Moyenne globale notes de classe: ${classGlobalAverage.toFixed(2)}, Coef: ${classCoefficient}, Valeur pondérée: ${classWeightedValue.toFixed(2)}`);
                    
                    totalWeightedValue += classWeightedValue;
                    totalWeight += classCoefficient;
                }
            }

            // 2. Traiter les examens (individuellement)
            for (const category of examCategories) {
                const categoryGrades = gradesByCategory.get(category.id) || [];
                
                if (categoryGrades.length === 0) {
                    categoryBreakdown[category.id] = {
                        categoryName: category.name,
                        categoryCode: category.code,
                        average: 0,
                        weight: category.weight,
                        gradesCount: 0,
                        grades: [],
                        isExam: true
                    };
                    console.log(`Examen "${category.name}" (coef ${category.weight}): Aucune note - ignoré`);
                    continue;
                }

                const normalizedScores = categoryGrades.map(g => {
                    if (config.normalizeScores) {
                        return (g.score / g.maxScore) * config.finalGradeBase;
                    }
                    return g.score;
                });

                const categoryAverage = normalizedScores.reduce((a, b) => a + b, 0) / normalizedScores.length;
                const weightedValue = categoryAverage * category.weight;

                console.log(`Examen "${category.name}" (coef ${category.weight}):`, {
                    notes: categoryGrades,
                    notesNormalisees: normalizedScores,
                    moyenneCategorie: categoryAverage,
                    valeurPonderee: weightedValue
                });

                categoryBreakdown[category.id] = {
                    categoryName: category.name,
                    categoryCode: category.code,
                    average: Math.round(categoryAverage * 100) / 100,
                    weight: category.weight,
                    gradesCount: categoryGrades.length,
                    grades: categoryGrades,
                    isExam: category.isExam || false
                };

                totalWeightedValue += weightedValue;
                totalWeight += category.weight;
            }

            console.log(`Calcul final: ${totalWeightedValue.toFixed(2)} / ${totalWeight} = ${(totalWeightedValue / totalWeight).toFixed(2)}`);
            let finalAverage: number;
            if (config.calculationStrategy === 'SIMPLE') {
                console.log('Stratégie: SIMPLE (moyenne de toutes les notes sans coefficients)');
                const allNormalizedScores = entries.map(e => {
                    if (config.normalizeScores) {
                        return (e.score / e.maxScore) * config.finalGradeBase;
                    }
                    return e.score;
                });
                finalAverage = allNormalizedScores.length > 0 
                    ? allNormalizedScores.reduce((a, b) => a + b, 0) / allNormalizedScores.length 
                    : 0;
                console.log(`Moyenne simple: ${allNormalizedScores.join(' + ')} / ${allNormalizedScores.length} = ${finalAverage}`);
            } else {
                console.log('Stratégie: PONDÉRÉE (avec coefficients)');
                finalAverage = totalWeight > 0 ? totalWeightedValue / totalWeight : 0;
                console.log(`Moyenne pondérée: ${totalWeightedValue} / ${totalWeight} = ${finalAverage}`);
            }

            finalAverage = Math.round(finalAverage * 100) / 100;
            console.log(`Moyenne finale arrondie: ${finalAverage} / ${config.finalGradeBase}`);

            // Sauvegarder dans le cache
            let calculated = await this.calculatedGradeRepository.findOne({
                where: { studentId, courseId, period }
            });

            if (!calculated) {
                calculated = new CalculatedGradeEntity();
                calculated.studentId = studentId;
                calculated.courseId = courseId;
                calculated.period = period;
            }

            calculated.finalAverage = finalAverage;
            calculated.configId = config.id;
            calculated.categoryBreakdown = categoryBreakdown;

            console.log('💾 Sauvegarde categoryBreakdown:', JSON.stringify(categoryBreakdown));

            await this.calculatedGradeRepository.save(calculated);

            return {
                success: true,
                data: calculated,
                message: "Moyenne calculée",
                error: null
            };
        } catch (error) {
            console.error("Erreur calculateAndCacheGrade:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors du calcul",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Récupère la moyenne calculée (avec recalcul si nécessaire)
     */
    async getCalculatedGrade(
        studentId: number,
        courseId: number,
        classId: number,
        schoolId: number,
        period: string
    ): Promise<ResultType<CalculatedGradeEntity>> {
        try {
            let calculated = await this.calculatedGradeRepository.findOne({
                where: { studentId, courseId, period }
            });

            if (!calculated) {
                // Calculer si pas en cache
                return await this.calculateAndCacheGrade(studentId, courseId, classId, schoolId, period);
            }

            return {
                success: true,
                data: calculated,
                message: "Moyenne récupérée",
                error: null
            };
        } catch (error) {
            console.error("Erreur getCalculatedGrade:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Supprime une note
     */
    async deleteGradeEntry(entryId: number): Promise<ResultType<null>> {
        try {
            const entry = await this.gradeEntryRepository.findOne({ where: { id: entryId } });
            if (!entry) {
                throw new Error("Note non trouvée");
            }

            await this.gradeEntryRepository.remove(entry);
            await this.invalidateCalculatedGrade(entry.studentId, entry.courseId, entry.period);

            return {
                success: true,
                data: null,
                message: "Note supprimée",
                error: null
            };
        } catch (error) {
            console.error("Erreur deleteGradeEntry:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la suppression",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Invalide le cache d'une moyenne calculée
     */
    private async invalidateCalculatedGrade(studentId: number, courseId: number, period: string): Promise<void> {
        try {
            await this.calculatedGradeRepository.delete({ studentId, courseId, period });
        } catch (error) {
            console.error("Erreur invalidation cache:", error);
        }
    }

    /**
     * Invalide le cache des moyennes pour une classe et période
     */
    async invalidateCacheByClass(classId: number, period: string): Promise<ResultType<{ deleted: number }>> {
        try {
            // Récupérer les étudiants de la classe
            const { StudentEntity } = await import("../entities/students");
            const dataSource = AppDataSource.getInstance();
            const students = await dataSource.getRepository(StudentEntity)
                .createQueryBuilder('student')
                .innerJoin('student.grade', 'grade')
                .where('grade.id = :classId', { classId })
                .select(['student.id'])
                .getMany();
            
            let deletedCount = 0;
            for (const student of students) {
                const result = await this.calculatedGradeRepository.delete({ studentId: student.id, period });
                deletedCount += result.affected || 0;
            }
            
            console.log(`✅ Cache invalidé: ${deletedCount} moyennes supprimées pour la classe ${classId}, période ${period}`);
            
            return {
                success: true,
                data: { deleted: deletedCount },
                message: `${deletedCount} moyennes recalculées`,
                error: null
            };
        } catch (error) {
            console.error("Erreur invalidation cache par classe:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de l'invalidation du cache",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Récupère toutes les moyennes d'un élève pour une période
     * STRICT par année (dérivé student.schoolYear). schoolYear absent → courante.
     */
    async getStudentAverages(
        studentId: number,
        classId: number,
        schoolId: number,
        period: string,
        schoolYear?: string
    ): Promise<ResultType<CalculatedGradeEntity[]>> {
        let sy: string;
        try {
            const { resolveStrictSchoolYear } = await import("../lib/yearGuard");
            sy = await resolveStrictSchoolYear(schoolYear, "gradeEntry:getStudentAverages");
        } catch (e) {
            return { success: false, data: null, message: e instanceof Error ? e.message : "Année scolaire invalide", error: "VALIDATION" };
        }
        try {
            const { matchesSchoolYearValue } = await import("../lib/schoolYear");
            try {
                const ds = AppDataSource.getInstance();
                const st: any = await ds.getRepository(StudentEntity).findOne({ where: { id: studentId } }).catch(() => null);
                if (st && !matchesSchoolYearValue((st as any)?.schoolYear, sy)) {
                    return { success: true, data: [], message: `Aucune moyenne (élève hors année ${sy})`, error: null };
                }
            } catch { /* best-effort */ }
            const averages = await this.calculatedGradeRepository.find({
                where: { studentId, period },
                relations: ['course']
            });

            return {
                success: true,
                data: averages,
                message: "Moyennes récupérées",
                error: null
            };
        } catch (error) {
            console.error("Erreur getStudentAverages:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors de la récupération",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Calcule le classement des élèves d'une classe pour une période donnée
     * @param classId - L'identifiant de la classe
     * @param schoolId - L'identifiant de l'école
     * @param period - La période (ex: "Trimestre 1")
     * @returns Un tableau contenant le classement des élèves avec leur rang et moyenne générale
     */
    // STRICT par année (élèves filtrés student.schoolYear = canon). Année vide → [].
    async getClassRankings(
        classId: number,
        schoolId: number,
        period: string,
        schoolYear?: string
    ): Promise<ResultType<Array<{
        studentId: number;
        studentName: string;
        generalAverage: number;
        rank: number;
        totalCoefficients: number;
    }>>> {
        let sy: string;
        try {
            const { resolveStrictSchoolYear: resolveStrictRank } = await import("../lib/yearGuard");
            sy = await resolveStrictRank(schoolYear, "gradeEntry:getClassRankings");
        } catch (e) {
            return { success: false, data: null, message: e instanceof Error ? e.message : "Année scolaire invalide", error: "VALIDATION" };
        }
        try {
            const dataSource = AppDataSource.getInstance();
            const { matchesSchoolYearValue } = await import("../lib/schoolYear");

            // Récupérer tous les élèves de la classe - utiliser la classe directement
            const studentRepo = dataSource.getRepository(StudentEntity);
            const allStudents = await studentRepo.find({
                where: { grade: { id: classId } },
                relations: ['grade']
            });
            const students = allStudents.filter((s: any) => matchesSchoolYearValue((s as any)?.schoolYear, sy));

            if (students.length === 0) {
                return {
                    success: true,
                    data: [],
                    message: "Aucun élève dans cette classe",
                    error: null
                };
            }

            // Récupérer les cours de la classe avec leurs coefficients
            // IMPORTANT: utiliser la même requête que getCentralizedRankings pour
            // assurer la cohérence entre le classement du bulletin et celui de la
            // fiche de centralisation. CourseEntity expose deux relations vers
            // GradeEntity: `grades` (ManyToMany, relation actuelle) et `grade`
            // (ManyToOne, relation legacy). Il faut considérer les deux.
            const courseRepo = dataSource.getRepository(CourseEntity);
            const courses = await courseRepo
                .createQueryBuilder('course')
                .leftJoinAndSelect('course.grades', 'grades')
                .leftJoinAndSelect('course.grade', 'grade')
                .where('grades.id = :classId OR grade.id = :classId', { classId })
                .distinct(true)
                .getMany();

            const courseCoefficients = new Map<number, number>();
            courses.forEach(course => {
                if (course && course.id != null) {
                    courseCoefficients.set(course.id, course.coefficient || 1);
                }
            });
            const courseIds = Array.from(courseCoefficients.keys());

            const studentAverages: Array<{
                studentId: number;
                studentName: string;
                generalAverage: number;
                totalCoefficients: number;
                hasGrades: boolean;
            }> = [];

            for (const student of students) {
                // Restreindre aux moyennes des matières effectivement rattachées
                // à la classe. Sans ce filtre, des moyennes orphelines (ex: matière
                // détachée de la classe) pourraient être prises en compte avec un
                // coefficient de 1, faussant la moyenne générale et donc le rang.
                const averages = courseIds.length > 0
                    ? await this.calculatedGradeRepository.find({
                        where: {
                            studentId: student.id,
                            courseId: In(courseIds),
                            period
                        }
                    })
                    : [];

                let totalWeightedValue = 0;
                let totalCoefficients = 0;

                if (averages.length > 0) {
                    for (const avg of averages) {
                        const coefficient = courseCoefficients.get(avg.courseId);
                        if (coefficient === undefined) continue;
                        totalWeightedValue += avg.finalAverage * coefficient;
                        totalCoefficients += coefficient;
                    }

                    console.log(`Élève ${student.id} (${student.firstname} ${student.lastname}): ${totalCoefficients > 0 ? (totalWeightedValue / totalCoefficients).toFixed(2) : '0.00'}/20 (${averages.length} matières)`);
                } else {
                    console.log(`Élève ${student.id} (${student.firstname} ${student.lastname}): Aucune note`);
                }

                const generalAverage = totalCoefficients > 0 
                    ? Math.round((totalWeightedValue / totalCoefficients) * 100) / 100 
                    : 0;

                studentAverages.push({
                    studentId: student.id,
                    studentName: `${student.firstname} ${student.lastname}`,
                    generalAverage,
                    totalCoefficients,
                    hasGrades: averages.length > 0
                });
            }

            // Trier par moyenne décroissante (les élèves sans notes à la fin)
            studentAverages.sort((a, b) => {
                // Si un élève n'a pas de notes, il est classé après ceux qui en ont
                if (!a.hasGrades && b.hasGrades) return 1;
                if (a.hasGrades && !b.hasGrades) return -1;
                return b.generalAverage - a.generalAverage;
            });

            // Attribuer les rangs (gérer les ex-aequo)
            const rankings = studentAverages.map((student, index, array) => {
                // Les élèves sans notes n'ont pas de rang
                if (!student.hasGrades) {
                    return {
                        studentId: student.studentId,
                        studentName: student.studentName,
                        generalAverage: student.generalAverage,
                        totalCoefficients: student.totalCoefficients,
                        rank: null
                    };
                }

                let rank = index + 1;
                
                // Si la moyenne est identique à celle du précédent, même rang
                if (index > 0 && student.generalAverage === array[index - 1].generalAverage) {
                    rank = (array[index - 1] as any).rank;
                }
                
                return {
                    studentId: student.studentId,
                    studentName: student.studentName,
                    generalAverage: student.generalAverage,
                    totalCoefficients: student.totalCoefficients,
                    rank
                };
            });

            return {
                success: true,
                data: rankings,
                message: `Classement calculé pour ${rankings.length} élèves`,
                error: null
            };
        } catch (error) {
            console.error("Erreur getClassRankings:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors du calcul du classement",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    /**
     * Récupère le rang d'un élève spécifique dans sa classe
     * @param studentId - L'identifiant de l'élève
     * @param classId - L'identifiant de la classe
     * @param schoolId - L'identifiant de l'école
     * @param period - La période
     * @returns Le rang de l'élève et sa moyenne
     */
    async getStudentRank(
        studentId: number,
        classId: number,
        schoolId: number,
        period: string,
        schoolYear?: string
    ): Promise<ResultType<{
        studentId: number;
        rank: number;
        generalAverage: number;
        totalStudents: number;
        classAverage: number;
    }>> {
        try {
            const rankingsResult = await this.getClassRankings(classId, schoolId, period, schoolYear);
            
            if (!rankingsResult.success || !rankingsResult.data) {
                throw new Error("Impossible de calculer le classement");
            }

            const rankings = rankingsResult.data;
            const studentRanking = rankings.find(r => r.studentId === studentId);

            if (!studentRanking) {
                return {
                    success: false,
                    data: null,
                    message: "Élève non trouvé dans le classement (pas de notes)",
                    error: "STUDENT_NOT_RANKED"
                };
            }

            // Calculer la moyenne de classe
            const classAverage = rankings.length > 0
                ? Math.round((rankings.reduce((sum, r) => sum + r.generalAverage, 0) / rankings.length) * 100) / 100
                : 0;

            return {
                success: true,
                data: {
                    studentId,
                    rank: studentRanking.rank,
                    generalAverage: studentRanking.generalAverage,
                    totalStudents: rankings.length,
                    classAverage
                },
                message: "Rang calculé avec succès",
                error: null
            };
        } catch (error) {
            console.error("Erreur getStudentRank:", error);
            return {
                success: false,
                data: null,
                message: "Erreur lors du calcul du rang",
                error: error instanceof Error ? error.message : "Erreur inconnue"
            };
        }
    }

    async getCentralizedRankings(
        filters?: {
            gradeId: number;
            period?: string;
            schoolYear?: string;
        }
    ): Promise<ResultType<Array<{
        studentId: number;
        firstname: string;
        lastname: string;
        generalAverage: number;
        rank: number;
        totalScores: number;
        averageScores: number;
    }>>> {
        try {
            if (!filters || typeof filters !== 'object') {
                throw new Error('Filtres non valides');
            }

            if (!filters.gradeId || typeof filters.gradeId !== 'number' || isNaN(filters.gradeId) || filters.gradeId <= 0) {
                throw new Error(`gradeId invalide: ${filters.gradeId}`);
            }
            // STRICT année centralisé (dérivé student.schoolYear). Absent → courante + warn ; invalide → throw VALIDATION.
            let syCentral: string;
            try {
                const { resolveStrictSchoolYear } = await import("../lib/yearGuard");
                syCentral = await resolveStrictSchoolYear((filters as any)?.schoolYear, "gradeEntry:getCentralizedRankings");
            } catch (e) {
                throw new Error(e instanceof Error ? e.message : "VALIDATION: Année scolaire invalide");
            }

            const dataSource = AppDataSource.getInstance();
            const studentRepo = dataSource.getRepository(StudentEntity);
            const courseRepo:Repository<CourseEntity> = dataSource.getRepository(CourseEntity);
            const schoolRepo = dataSource.getRepository(SchoolEntity);

            // Get school ID for fallback recalculation
            let schoolId = 0;
            try {
                const school = await schoolRepo.findOne({ where: {} });
                if (school?.id) schoolId = school.id;
            } catch (e) {
                console.warn('Could not determine school ID for fallback recalculation', e);
            }

            let students: any[] = [];
            try {
                students = await studentRepo.find({
                    where: { grade: { id: filters.gradeId } },
                    relations: ['grade']
                });
            } catch (studentError) {
                throw new Error(`Erreur lors de la récupération des étudiants: ${studentError instanceof Error ? studentError.message : 'Unknown error'}`);
            }

            let courses: any[];
            try {
                courses = await courseRepo.createQueryBuilder('course')
                    .leftJoinAndSelect('course.grades', 'grades')
                    .leftJoinAndSelect('course.grade', 'grade')
                    .where('grades.id = :gradeId OR grade.id = :gradeId', { gradeId: filters.gradeId })
                    .distinct(true)
                    .getMany();
            } catch (courseError) {
                throw new Error(`Erreur lors de la récupération des matières: ${courseError instanceof Error ? courseError.message : 'Unknown error'}`);
            }

            // STRICT : ne garde que les élèves de l'année (année vide → []).
            try {
                const { matchesSchoolYearValue } = await import("../lib/schoolYear");
                students = (students as any[]).filter((s: any) => matchesSchoolYearValue((s as any)?.schoolYear, syCentral));
            } catch { /* best-effort */ }

            const courseMap = new Map<number, any>();
            courses.forEach(course => {
                if (course && course.id) {
                    courseMap.set(course.id, course);
                }
            });

            // Pour chaque élève, calculer sa note finale
            const studentResults: Array<{
                studentId: number;
                matricule: string;
                firstname: string;
                lastname: string;
                generalAverage: number;
                rank: number;
                totalScores: number;
                averageScores: number;
                scores: Array<{
                    courseId: number;
                    courseName: string;
                    score: number;
                    coefficient: number;
                    weightedScore: number;
                }>;
            }> = [];

            for (const student of students) {
                try {
                    console.log(`\n--- Traitement étudiant ${student.id} ---`);
                    console.log('Données étudiant avant:', {
                        id: student.id,
                        matricule: student.matricule,
                        firstname: student.firstname,
                        lastname: student.lastname,
                        gradeId: student.grade?.id
                    });
                    
                    // Vérification du matricule
                    if (!student.matricule) {
                        console.warn(`⚠️ Aucun matricule trouvé pour l'étudiant ${student.id}`);
                    }
                    
                    let totalWeightedValue = 0;
                    let totalCoefficients = 0;
                    let averageScores = 0;
                    let scoreCount = 0;
                    
                    const courseIds = Array.from(courseMap.keys());

                    // Période demandée, ou "Toutes" = moyenne des trimestres/périodes
                    // du niveau qui contiennent des notes pour cet élève.
                    const { periods: levelPeriods } = await this.resolveGradePeriods(filters.gradeId);
                    const requestedPeriod = normalizePeriodName(filters?.period) || undefined;
                    let periodsToUse: string[] = [];
                    if (requestedPeriod) {
                        periodsToUse = [requestedPeriod];
                    } else {
                        try {
                            const distinctPeriods = await this.gradeEntryRepository
                                .createQueryBuilder('ge')
                                .select('DISTINCT ge.period', 'period')
                                .where('ge.studentId = :studentId AND ge.courseId IN (:...courseIds)', {
                                    studentId: student.id,
                                    courseIds: courseIds.length > 0 ? courseIds : [-1]
                                })
                                .getRawMany();
                            const existing = new Set(
                                distinctPeriods.map((r: any) => normalizePeriodName(r.period)).filter(Boolean)
                            );
                            periodsToUse = levelPeriods.filter((p) => existing.has(p));
                        } catch (e) {
                            console.warn('Impossible de récupérer les périodes distinctes', e);
                        }
                        if (periodsToUse.length === 0) periodsToUse = [levelPeriods[0]];
                    }

                    const courseAccum = new Map<number, { sum: number; count: number }>();
                    for (const period of periodsToUse) {
                        let averages = await this.calculatedGradeRepository.find({
                            where: {
                                studentId: student.id,
                                courseId: In(courseIds),
                                period
                            }
                        });
                        const foundCourseIds = new Set(averages.map(a => a.courseId));
                        const missingCourseIds = courseIds.filter(cId => !foundCourseIds.has(cId));
                        if (missingCourseIds.length > 0 && courseIds.length > 0) {
                            console.log("Recalcul de " + missingCourseIds.length + " matière(s) pour élève " + student.id + " période " + period);
                            for (const cId of missingCourseIds) {
                                try {
                                    await this.calculateAndCacheGrade(student.id, cId, filters.gradeId, schoolId, period);
                                } catch (calcErr) {
                                    console.warn('Échec recalcul élève ' + student.id + ' matière ' + cId + ':', calcErr);
                                }
                            }
                            averages = await this.calculatedGradeRepository.find({
                                where: {
                                    studentId: student.id,
                                    courseId: In(courseIds),
                                    period
                                }
                            });
                        }
                        for (const avg of averages) {
                            if (!avg.courseId || avg.finalAverage == null) continue;
                            const acc = courseAccum.get(avg.courseId) ?? { sum: 0, count: 0 };
                            acc.sum += Number(avg.finalAverage);
                            acc.count += 1;
                            courseAccum.set(avg.courseId, acc);
                        }
                    }
                    const averages = Array.from(courseAccum.entries()).map(([courseId, acc]) => ({
                        courseId,
                        finalAverage: acc.count > 0 ? Math.round((acc.sum / acc.count) * 100) / 100 : 0,
                    }));

                    const studentScores: Array<{
                        courseId: number;
                        courseName: string;
                        score: number;
                        coefficient: number;
                        weightedScore: number;
                    }> = [];

                    for (const avg of averages) {
                        if (!avg.courseId) {
                            console.warn(`⚠️ Aucun courseId trouvé dans la moyenne pour l'étudiant ${student.id}`);
                            continue;
                        }
                        const course = courseMap.get(avg.courseId);
                        if (!course) {
                            console.warn(`⚠️ Matière non trouvée dans le map pour courseId ${avg.courseId}`);
                            continue;
                        }
                        
                        const coefficient = course?.coefficient || 1;
                        const weightedScore = avg.finalAverage * coefficient;
                        
                        totalWeightedValue += weightedScore;
                        totalCoefficients += coefficient;
                        averageScores += avg.finalAverage;
                        scoreCount += 1;
                        studentScores.push({
                            courseId: avg.courseId,
                            courseName: course?.name || '',
                            score: avg.finalAverage,
                            coefficient: coefficient,
                            weightedScore: weightedScore
                        });
                    }

                    const generalAverage = totalCoefficients > 0 
                        ? Math.round((totalWeightedValue / totalCoefficients) * 100) / 100 
                        : 0;
                    const unweightedAverage = scoreCount > 0
                        ? Math.round((averageScores / scoreCount) * 100) / 100
                        : 0;
                    
                    console.log(`✅ Élève ${student.id} (${student.matricule || 'sans matricule'} ${student.firstname} ${student.lastname}): ${generalAverage}/20 (${averages.length} matières)`);
                    
                    studentResults.push({
                        studentId: student.id,
                        matricule: student.matricule || '',
                        firstname: student.firstname,
                        lastname: student.lastname,
                        generalAverage,
                        rank: 0, // sera calculé après
                        totalScores: totalCoefficients,
                        averageScores: unweightedAverage,
                        scores: studentScores
                    });
                } catch (studentLoopError) {
                    console.error(`❌ Erreur lors du traitement de l'étudiant ${student.id}:`, studentLoopError);
                    // Continuer avec les autres étudiants même si un échoue
                }
            }

            // Trier par moyenne générale décroissante
            studentResults.sort((a, b) => b.generalAverage - a.generalAverage);

            // Attribuer les rangs (gérer les ex-aequo)
            const rankings = studentResults.map((student, index, array) => {
                let rank = index + 1;
                if (index > 0 && student.generalAverage === (array[index - 1] as any).generalAverage) {
                    rank = (array[index - 1] as any).rank;
                }
                return {
                    ...student,
                    rank
                };
            });

            // class aevrage
            const classAverage = rankings.length > 0
                ? Math.round((rankings.reduce((sum, r) => sum + r.generalAverage, 0) / rankings.length) * 100) / 100
                : 0;

            // Vérifier que les données sont valides
            if (!rankings || !Array.isArray(rankings)) {
                throw new Error('Les données de classement ne sont pas valides (pas un tableau)');
            }

            // Vérifier que chaque élève a les champs requis
            const invalidStudents = rankings.filter((r: any) => 
                !r.studentId || 
                r.firstname === undefined || 
                r.lastname === undefined ||
                r.generalAverage === undefined
            );

            if (invalidStudents.length > 0) {
                console.error('⚠️ Étudiants avec des données invalides:', invalidStudents);
            }

            return {
                success: true,
                data: rankings,
                message: `Classement calculé pour ${rankings.length} élèves`,
                error: null
            };
        } catch (error) {
            console.error('❌ ERREUR CRITIQUE DANS getCentralizedRankings:', error);
            console.error('Stack trace:', error instanceof Error ? error.stack : 'No stack trace');
            const errorMessage = error instanceof Error ? error.message : "Erreur inconnue";
            return {
                success: false,
                data: null,
                message: `Erreur lors du calcul du classement centralisé: ${errorMessage}`,
                error: errorMessage
            };
        }
    }

    async getAnnualRankings(
        filters?: {
            gradeId: number;
            schoolYear?: string;
            periods?: string[];
        }
    ): Promise<ResultType<Array<{
        studentId: number;
        matricule: string;
        firstname: string;
        lastname: string;
        sex: 'male' | 'female';
        trim1Average: number;
        trim2Average: number;
        trim3Average: number;
        annualAverage: number;
        rank: number;
        totalScores: number;
        averageScores: number;
        periodAverages: number[];
        periods: string[];
        distinctions: {
            tableauHonneur: boolean;
            encouragements: boolean;
            felicitations: boolean;
        };
        discipline: {
            avertissementTravail: boolean;
            blameTravail: boolean;
            avertissementConduite: boolean;
            blameConduite: boolean;
            exclusionTemporaire: boolean;
        };
        finalDecision: string;
    }>>> {
        try {
            if (!filters || typeof filters !== 'object') {
                throw new Error('Filtres non valides');
            }

            if (!filters.gradeId || typeof filters.gradeId !== 'number' || isNaN(filters.gradeId) || filters.gradeId <= 0) {
                throw new Error(`gradeId invalide: ${filters.gradeId}`);
            }
            // STRICT année (dérivé student.schoolYear). Absent → courante + warn ; invalide → throw VALIDATION.
            let syAnnual: string;
            try {
                const { resolveStrictSchoolYear } = await import("../lib/yearGuard");
                syAnnual = await resolveStrictSchoolYear((filters as any)?.schoolYear, "gradeEntry:getAnnualRankings");
            } catch (e) {
                throw new Error(e instanceof Error ? e.message : "VALIDATION: Année scolaire invalide");
            }

            const dataSource = AppDataSource.getInstance();
            const studentRepo = dataSource.getRepository(StudentEntity);
            const courseRepo: Repository<CourseEntity> = dataSource.getRepository(CourseEntity);
            const schoolRepo = dataSource.getRepository(SchoolEntity);

            // Get school ID for fallback recalculation
            let schoolId = 0;
            try {
                const school = await schoolRepo.findOne({ where: {} });
                if (school?.id) schoolId = school.id;
            } catch (e) {
                console.warn('Could not determine school ID for fallback recalculation', e);
            }

            let studentsAnnual: any[] = await studentRepo.find({
                where: { grade: { id: filters.gradeId } },
                relations: ['grade']
            });
            try {
                const { matchesSchoolYearValue } = await import("../lib/schoolYear");
                studentsAnnual = (studentsAnnual as any[]).filter((s: any) => matchesSchoolYearValue((s as any)?.schoolYear, syAnnual));
            } catch { /* best-effort */ }
            const students = studentsAnnual;

            const courses = await courseRepo.createQueryBuilder('course')
                .leftJoinAndSelect('course.grades', 'grades')
                .leftJoinAndSelect('course.grade', 'grade')
                .where('grades.id = :gradeId OR grade.id = :gradeId', { gradeId: filters.gradeId })
                .distinct(true)
                .getMany();

            const courseMap = new Map<number, any>();
            courses.forEach(course => {
                if (course && course.id) {
                    courseMap.set(course.id, course);
                }
            });

            // Périodes = celles DU NIVEAU de la classe (grade.level) :
            // 2 en secondaire (Semestre 1-2), 3 en primaire/préscolaire.
            // Ordre : filtres explicites (normalisés) > année courante DU NIVEAU
            // > canon du niveau. Jamais de DEFAULT_PERIODS global ni d'index dur.
            const { level: gradeLevel, periods: levelPeriods } = await this.resolveGradePeriods(filters.gradeId);
            let periods = (filters?.periods ?? []).map((p) => normalizePeriodName(p)).filter(Boolean);
            if (periods.length === 0) {
                try {
                    const { YearRepartitionEntity } = await import('../entities/yearRepartition');
                    const yearRepo = dataSource.getRepository(YearRepartitionEntity);
                    const scoped: any[] = await yearRepo.find({ where: { isCurrent: true } as any }).catch(() => []);
                    // Courante du niveau exact d'abord, repli globale (level NULL).
                    const currentYear = scoped.find((y) => (y.status ?? "active") !== "closed" && levelOfGrade({ level: (y as any).level }) === gradeLevel && (y.periodConfigurations?.length))
                        ?? scoped.find((y) => (y.status ?? "active") !== "closed" && levelOfGrade({ level: (y as any).level }) == null && (y.periodConfigurations?.length));
                    if (currentYear?.periodConfigurations?.length) {
                        const names = currentYear.periodConfigurations.map((p: any) => normalizePeriodName(p.name)).filter(Boolean);
                        if (names.length) periods = names;
                    }
                } catch (e) {
                    console.warn('Could not load year periods, using level canon', e);
                }
            }
            if (periods.length === 0) {
                periods = [...levelPeriods];
            }

            const courseIds = Array.from(courseMap.keys());

            const studentResults: Array<{
                studentId: number;
                matricule: string;
                firstname: string;
                lastname: string;
                sex: 'male' | 'female';
                trim1Average: number;
                trim2Average: number;
                trim3Average: number;
                annualAverage: number;
                rank: number;
                totalScores: number;
                averageScores: number;
                periodAverages: number[];
                periods: string[];
                distinctions: {
                    tableauHonneur: boolean;
                    encouragements: boolean;
                    felicitations: boolean;
                };
                discipline: {
                    avertissementTravail: boolean;
                    blameTravail: boolean;
                    avertissementConduite: boolean;
                    blameConduite: boolean;
                    exclusionTemporaire: boolean;
                };
                finalDecision: string;
            }> = [];

            for (const student of students) {
                try {
                    const periodAverages: number[] = [];

                    for (const period of periods) {
                        // Check if actual grade entries exist for this period
                        const entryCount = courseIds.length > 0
                            ? await this.gradeEntryRepository.count({
                                where: {
                                    studentId: student.id,
                                    courseId: In(courseIds),
                                    period: period
                                }
                              })
                            : 0;

                        let averages = await this.calculatedGradeRepository.find({
                            where: {
                                studentId: student.id,
                                courseId: In(courseIds),
                                period: period
                            }
                        });

                        // Fallback: if no calculated averages but grade entries exist, try to recalculate
                        if (averages.length === 0 && courseIds.length > 0 && entryCount > 0) {
                            console.log(`⚠️ PV: Aucune moyenne calculée pour élève ${student.id} période "${period}" — tentative de recalcul...`);
                            for (const cId of courseIds) {
                                try {
                                    await this.calculateAndCacheGrade(student.id, cId, filters.gradeId, schoolId, period);
                                } catch (calcErr) {
                                    console.warn(`❌ Échec recalcul PV élève ${student.id} matière ${cId}:`, calcErr);
                                }
                            }
                            averages = await this.calculatedGradeRepository.find({
                                where: {
                                    studentId: student.id,
                                    courseId: In(courseIds),
                                    period: period
                                }
                            });
                        }

                        let totalWeightedValue = 0;
                        let totalCoefficients = 0;
                        let scoreCount = 0;

                        for (const avg of averages) {
                            const course = courseMap.get(avg.courseId);
                            if (!course) continue;
                            const coefficient = course?.coefficient || 1;
                            totalWeightedValue += avg.finalAverage * coefficient;
                            totalCoefficients += coefficient;
                            scoreCount += 1;
                        }

                        // -1 means "no data entered for this period"
                        const periodAverage = entryCount > 0 && totalCoefficients > 0
                            ? Math.round((totalWeightedValue / totalCoefficients) * 100) / 100
                            : (entryCount > 0 ? 0 : -1);
                        periodAverages.push(periodAverage);
                    }

                    // Calculate annual average from non-empty periods only
                    const nonEmptyAverages = periodAverages.filter(a => a !== -1);
                    const annualAverage = nonEmptyAverages.length > 0
                        ? Math.round((nonEmptyAverages.reduce((sum, val) => sum + val, 0) / nonEmptyAverages.length) * 100) / 100
                        : 0;

                    const sex = (student.sex === 'male' || student.sex === 'female') ? student.sex : 'male';

                    const { baseForLevel, evaluateAnnual } = await import("../lib/grading");
                    const gradeBase = baseForLevel(gradeLevel);
                    const annualEval = evaluateAnnual(annualAverage, gradeBase, gradeLevel);
                    const distinctions = annualEval.distinctions;
                    const discipline = annualEval.discipline;
                    const finalDecision = annualEval.finalDecision;

                    // Moyennes par période SANS index en dur : mapping dynamique
                    // (2 périodes en secondaire, 3 sinon). Champs trim* gardés
                    // pour compat frontend (trim3 = 0 quand 2 périodes).
                    const atIdx = (i: number) => (periodAverages[i] !== undefined && periodAverages[i] !== -1 ? periodAverages[i] : 0);
                    studentResults.push({
                        studentId: student.id,
                        matricule: student.matricule || '',
                        firstname: student.firstname || '',
                        lastname: student.lastname || '',
                        sex: sex as 'male' | 'female',
                        trim1Average: atIdx(0),
                        trim2Average: atIdx(1),
                        trim3Average: atIdx(2),
                        annualAverage,
                        base: gradeBase,
                        rank: 0,
                        totalScores: 0,
                        averageScores: 0,
                        periodAverages,
                        periods,
                        distinctions,
                        discipline,
                        finalDecision
                    });
                } catch (studentLoopError) {
                    console.error(`Erreur lors du traitement de l'étudiant ${student.id}:`, studentLoopError);
                }
            }

            studentResults.sort((a, b) => b.annualAverage - a.annualAverage);

            const rankings = studentResults.map((student, index, array) => {
                let rank = index + 1;
                if (index > 0 && student.annualAverage === array[index - 1].annualAverage) {
                    rank = array[index - 1].rank;
                }
                return { ...student, rank };
            });

            return {
                success: true,
                data: rankings,
                message: `Classement annuel calculé pour ${rankings.length} élèves`,
                error: null
            };
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : "Erreur inconnue";
            return {
                success: false,
                data: null,
                message: `Erreur lors du calcul du classement annuel: ${errorMessage}`,
                error: errorMessage
            };
        }
    }
}

