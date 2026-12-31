import { Entity, PrimaryGeneratedColumn, Column, OneToMany, OneToOne, JoinColumn, ManyToOne, Index, Unique } from "typeorm";
import { ScholarshipEntity } from "./scholarship";
import { GradeEntity } from "./grade";

@Entity("payment_configs")
@Index("IDX_payment_configs_schoolYear", ["schoolYear"])
@Unique("UQ_payment_configs_class_schoolYear", ["classId", "schoolYear"])
export class PaymentConfigEntity {
    @PrimaryGeneratedColumn()
    id!: number;
    @Column({ type: "varchar", length: 36, nullable: true, unique: true })
    remote_id?: string;
    @Column({ type: "varchar", length: 36, nullable: true })
    user_id?: string;
    @Column({ type: "varchar" })
    classId!: string;

    @Column({ type: "varchar", nullable: true })
    className?: string;

    @Column("decimal", { precision: 14, scale: 2, default: 0 })
    annualAmount!: number;

    @Column("decimal", { precision: 14, scale: 2, default: 0 })
    inscriptionFee!: number;

    @Column("decimal", { precision: 14, scale: 2, default: 0 })
    reInscriptionFee!: number;

    @Column("boolean", { default: false })
    allowScholarship!: boolean;

    @Column("simple-array", { nullable: true })
    scholarshipPercentages?: number[];

    @Column("text", { nullable: true })
    scholarshipCriteria?: string;

    @Column({ type: "varchar", nullable: true })
    schoolYear?: string;

    /** Niveau 3-niveaux (migration 178) via classId → grade.level. */
    @Column({ type: "text", nullable: true })
    level?: string | null;

    @OneToMany(() => ScholarshipEntity, scholarship => scholarship.config)
    scholarships!: ScholarshipEntity[];
} 


@Entity("inscription_fee")
export class InscriptionFeeEntity {
    @PrimaryGeneratedColumn()
    id?: number;
    @Column({ type: "varchar", length: 36, nullable: true, unique: true })
    remote_id?: string;
    @Column({ type: "decimal", precision: 14, scale: 2 })
    inscriptionFeeAmount?: number;
    @OneToOne(() => GradeEntity, {onDelete: 'CASCADE'})
    @JoinColumn()
    grade:GradeEntity
}


@Entity("payment_annual_config")
@Index("IDX_payment_annual_config_schoolYear", ["schoolYear"])
export class PaymentAnnualConfigEntity{
    @PrimaryGeneratedColumn()
    id?: number;
    @Column({ type: "varchar", length: 36, nullable: true, unique: true })
    remote_id?: string;
    @Column({ type: "numeric"})
    trancheCount?: number;
    @Column({ type: "varchar", nullable: true })
    schoolYear?: string;
    @OneToOne(() => GradeEntity, {onDelete: 'CASCADE'})
    @JoinColumn()
    grade?:GradeEntity
    @OneToMany(() => TranchConfigEntity, tranch => tranch.paymentAnnualConfig)
    tranches?: TranchConfigEntity[]
}


@Entity("tranch_config")
export class TranchConfigEntity {
    @PrimaryGeneratedColumn()
    id?: number;
    @Column({ type: "varchar", length: 36, nullable: true, unique: true })
    remote_id?: string;
    @Column({ type: "varchar"})
    tranchName?: string;
    /** Année scolaire canonique YYYY-YYYY ; NULL = legacy (cf. migration 174 + ADR NULLABLE/DEFAULT). */
    @Column({ type: "varchar", nullable: true })
    schoolYear?: string | null;
    @Column({ type: "decimal", precision: 14, scale: 2, default: 0 })
    amount!: number;
    @Column({ type: "integer", nullable: true })
    tranchMonthCount?: number;
    /** Ordre d'affichage/imputation (migration 180, défaut 0 = ordre d'insertion via id). */
    @Column({ type: "integer", default: 0 })
    position!: number;
    @ManyToOne(() => PaymentAnnualConfigEntity, {onDelete: 'CASCADE'})
    paymentAnnualConfig?:PaymentAnnualConfigEntity
    @OneToMany(() => TrancheEntryEntity, tranch => tranch.tranchConfig)
    entries?: TrancheEntryEntity[];
}

@Entity("mensuality_tranch")
export class TrancheEntryEntity {
    @PrimaryGeneratedColumn()
    id?: number;
    @Column({ type: "varchar", length: 36, nullable: true, unique: true })
    remote_id?: string;
    @Column({ type: "date"})
    startDate?: Date;
    @Column({ type: "date"})
    endDate?: Date;
    @ManyToOne(() => TranchConfigEntity, {onDelete: 'CASCADE'})
    tranchConfig?:TranchConfigEntity
}

