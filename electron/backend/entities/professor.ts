import { Column, Entity, JoinColumn, OneToOne, PrimaryGeneratedColumn, OneToMany, ManyToOne, CreateDateColumn, UpdateDateColumn, DeleteDateColumn } from "typeorm";
import { TeachingAssignmentEntity } from "./teaching";
import {ScheduleEntity} from "./schedule"
import { FileEntity } from "./file";

/**
 * ANNUAIRE GLOBAL — pas de `schoolYear` sur ProfessorEntity (choix volontaire, pas d'oubli).
 * Les profs ne sont JAMAIS clonés par yearService.cloneYearConfigs (sanctuaire
 * FORBIDDEN_CLONE_ENTITIES) et l'annuaire n'est pas filtré par année : c'est un
 * VIVIER de réaffectation (comme les élèves avant ReEnrollment), pas un effectif.
 * Le scope annuel passe par les AFFECTATIONS (TeachingAssignmentEntity.schoolYear,
 * migration 182) : le dashboard compte les profs ayant ≥1 affectation sur l'année
 * demandée (STRICT, NULL exclus) → 0 en année vide tant qu'aucune réaffectation
 * manuelle (createProfessor / updateProfessor / assignTeaching tamponnent l'année).
 * `getAllProfessors()` sans année reste GLOBAL (listes, planning, paie) ;
 * avec année canonique → seuls les réaffectés de l'année.
 */
@Entity("professors")
export class ProfessorEntity {
    @PrimaryGeneratedColumn()
    id!: number;

     // ✅ UUID de Supabase (ajouté pour synchronisation distante)
     @Column({ type: "varchar", length: 36, nullable: true, unique: true })
     remote_id?: string;
     @Column({ type: "varchar", length: 36, nullable: true })
     user_id?: string;

    @Column({ type: "text" })
    firstname!: string;

    @Column({ type: "text" })
    lastname!: string;

    @Column({ type: "text", unique: true, nullable: true })
    matricule!: string;

    @Column({ type: "text" })
    civility!: string;

    @Column({ type: "int", nullable: true })
    nbr_child!: number;

    @Column({ type: "text" })
    family_situation!: string;

    @Column({ type: 'datetime', nullable: true })
    birth_date!: Date;

    @Column({ type: "text" })
    birth_town!: string;

    @Column({ type: "text" })
    address!: string;

    @Column({ type: "text" })
    town!: string;

    @Column({ type: "text" })
    cni_number!: string;

    @Column({ type: 'varchar', length: 9, nullable: true, default: '#409EFF' })
    color?: string;

    /** Taux horaire (decimal 14,2, devise école via snapshot). */
    @Column("decimal", { precision: 14, scale: 2, default: 0 })
    hourlyRate!: number;

    /** Mode de paiement: monthly | hourly | custom. */
    @Column({ type: 'varchar', length: 20, default: 'monthly' })
    paymentMode!: string;

    @OneToOne(() => FileEntity, { nullable: true })
    @JoinColumn()
    photo?: FileEntity;

    @OneToMany(() => FileEntity, file => file.professor)
    documents!: FileEntity[];

    @ManyToOne(() => DiplomaEntity, { nullable: true })
    @JoinColumn()
    diploma?: DiplomaEntity;

    @OneToOne(() => QualificationEntity, { nullable: true })
    @JoinColumn()
    qualification?: QualificationEntity;

    @OneToMany(() => TeachingAssignmentEntity, teaching => teaching.professor)
    teaching!: TeachingAssignmentEntity[];
    @OneToMany(() => ScheduleEntity, schedule => schedule.professor)
    schedules: ScheduleEntity[];


    /**
     * Méthode statique pour générer un matricule
     * Cette méthode sera appelée depuis le service, pas directement dans l'entité
     */
    static generateMatricule(schoolName?: string): string {
        // Générer les initiales de l'école (2-3 lettres)
        let schoolPrefix = "PRF";
        if (schoolName) {
            // Extraire les initiales (première lettre de chaque mot)
            const words = schoolName.split(/\s+/);
            schoolPrefix = words
                .map((word: string) => word.charAt(0).toUpperCase())
                .join('')
                .substring(0, 3); // Limiter à 3 caractères maximum
        }
        
        const currentYear = new Date().getFullYear().toString().substring(2); // Prendre seulement les 2 derniers chiffres
        const randomPart = Math.floor(Math.random() * 10000)
            .toString()
            .padStart(4, "0");
            
        return `${schoolPrefix}-P${currentYear}${randomPart}`;
    }

    @CreateDateColumn()
    created_at?: Date;
    @UpdateDateColumn({ nullable: true })
    updated_at?: Date;
    @DeleteDateColumn({ nullable: true })
    deleted_at?: Date;
}

@Entity("qualification")
export class QualificationEntity {
    @PrimaryGeneratedColumn()
    id!: number;

    @Column({ type: "varchar", length: 36, nullable: true, unique: true })
    remote_id?: string;
    @Column({ type: "varchar", length: 36, nullable: true })
    user_id?: string;

    @Column({ type: 'varchar', length: 255 })
    name: string = '';

    @OneToMany(() => ProfessorEntity, professor => professor.qualification, { onDelete: "CASCADE" })
    professors!: ProfessorEntity[];

    @CreateDateColumn()
    created_at?: Date;
    @UpdateDateColumn({ nullable: true })
    updated_at?: Date;
    @DeleteDateColumn({ nullable: true })
    deleted_at?: Date;
}

@Entity("diploma")
export class DiplomaEntity {
    @PrimaryGeneratedColumn()
    id!: number;

    @Column({ type: "varchar", length: 36, nullable: true, unique: true })
    remote_id?: string;
    @Column({ type: "varchar", length: 36, nullable: true })
    user_id?: string;

    @Column({ type: 'varchar', length: 255 })
    name: string = '';

    @OneToMany(() => ProfessorEntity, professor => professor.diploma, { onDelete: "CASCADE" })
    professors!: ProfessorEntity[];

    @CreateDateColumn()
    created_at?: Date;
    @UpdateDateColumn({ nullable: true })
    updated_at?: Date;
    @DeleteDateColumn({ nullable: true })
    deleted_at?: Date;
}
