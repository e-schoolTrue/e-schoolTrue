import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, Index, Unique } from "typeorm";

/**
 * CustomPaymentConfig — configuration de paiement personnalisée par niveau.
 *
 * Remplace l'ancien `Map` mémoire volatile de PaymentService
 * (paymentService.ts:1288-1366). Upsert naturel par (gradeId, schoolYear)
 * canonique YYYY-YYYY. Les 3 blocs de configuration sont stockés en JSON
 * texte (TEXT) : monthlyConfig, installmentConfig, customSchedule.
 */
@Entity("custom_payment_configs")
@Unique("UQ_custom_payment_configs_grade_schoolYear", ["gradeId", "schoolYear"])
@Index("IDX_custom_payment_configs_schoolYear", ["schoolYear"])
@Index("IDX_custom_payment_configs_gradeId", ["gradeId"])
export class CustomPaymentConfigEntity {
    @PrimaryGeneratedColumn()
    id!: number;

    @Column({ type: "varchar", length: 36, nullable: true, unique: true })
    remote_id?: string;

    @Column({ type: "varchar", length: 36, nullable: true })
    user_id?: string;

    @Column({ type: "integer" })
    gradeId!: number;

    @Column({ type: "varchar", length: 150 })
    name!: string;

    @Column({ type: "varchar", length: 24, default: "monthly" })
    paymentType!: string;

    /** JSON sérialisé (objet monthlyConfig du frontend). */
    @Column({ type: "text", nullable: true })
    monthlyConfig?: string | null;

    /** JSON sérialisé (objet installmentConfig du frontend). */
    @Column({ type: "text", nullable: true })
    installmentConfig?: string | null;

    /** JSON sérialisé (objet customSchedule du frontend). */
    @Column({ type: "text", nullable: true })
    customSchedule?: string | null;

    @Column("decimal", { precision: 14, scale: 2, default: 0 })
    totalAnnualAmount!: number;

    @Column({ type: "boolean", default: false })
    isDefault!: boolean;

    /** Année scolaire canonique YYYY-YYYY (jamais vide : résolue à l'upsert). */
    @Column({ type: "varchar", default: "" })
    schoolYear!: string;

    @CreateDateColumn()
    created_at!: Date;

    @UpdateDateColumn({ nullable: true })
    updated_at?: Date;
}
