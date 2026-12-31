import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * ImputationOrder1800000000000 — ordre d'imputation persistant + positions.
 *
 * Contexte : l'ordre de paiement configuré (paymentImputationOrder
 * FIRST_FIRST/LAST_FIRST/...) ne se répercutait pas sur les reçus car
 * - CustomPaymentConfig vivait dans un Map mémoire volatile,
 * - payments n'avait pas de colonne imputation_order (tag texte dans
 *   `comment` uniquement),
 * - tranch_config / fee_items n'avaient pas de colonne position,
 * - receiptGet ne lisait que le tag.
 *
 * Contenu (idempotent, append-only, sans break) :
 * 1. CREATE TABLE IF NOT EXISTS "custom_payment_configs" (upsert naturel
 *    par gradeId+schoolYear via UNIQUE(gradeId, schoolYear)).
 * 2. ALTER payments ADD COLUMN "imputation_order" VARCHAR(24) NULL +
 *    backfill depuis le tag legacy `[Imputation:ORDER]` dans `comment`.
 * 3. ALTER tranch_config ADD COLUMN "position" INTEGER DEFAULT (0).
 * 4. ALTER fee_items ADD COLUMN "position" INTEGER DEFAULT (0).
 *
 * Lecture legacy du tag conservée côté services (1 version) : la colonne
 * fait foi, le tag reste le repli pour les paiements antérieurs dont le
 * backfill n'aurait rien extrait.
 *
 * Règles : jamais de DROP COLUMN, jamais de NOT NULL sans DEFAULT,
 * down() no-op (append-only). Suit le pattern 174/177/179.
 */
export class ImputationOrder1800000000000 implements MigrationInterface {
  name = "ImputationOrder1800000000000";
  public readonly timestamp = 1800000000000;

  private static readonly ORDERS = [
    "FIRST_FIRST",
    "LAST_FIRST",
    "LAST2_THEN_FIRST",
    "LAST3_THEN_FIRST",
  ] as const;

  private async addColumnIfMissing(
    q: QueryRunner,
    table: string,
    column: string,
    definition: string,
  ): Promise<void> {
    if (!(await q.hasTable(table))) return;
    if (!(await q.hasColumn(table, column))) {
      await q.query(`ALTER TABLE "${table}" ADD COLUMN ${definition}`);
    }
  }

  private async count(q: QueryRunner, sql: string, params: unknown[] = []): Promise<number> {
    const rows = (await q.query(sql, params as never[])) as Array<{ n: number }>;
    return Number(rows?.[0]?.n ?? -1);
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1) Table des configs personnalisées (idempotente).
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "custom_payment_configs" (` +
        `"id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, ` +
        `"remote_id" VARCHAR(36) NULL, ` +
        `"user_id" VARCHAR(36) NULL, ` +
        `"gradeId" INTEGER NOT NULL, ` +
        `"name" VARCHAR(150) NOT NULL, ` +
        `"paymentType" VARCHAR(24) NOT NULL DEFAULT ('monthly'), ` +
        `"monthlyConfig" TEXT NULL, ` +
        `"installmentConfig" TEXT NULL, ` +
        `"customSchedule" TEXT NULL, ` +
        `"totalAnnualAmount" DECIMAL(14,2) NOT NULL DEFAULT (0), ` +
        `"isDefault" BOOLEAN NOT NULL DEFAULT (0), ` +
        `"schoolYear" VARCHAR NOT NULL DEFAULT (''), ` +
        `"created_at" DATETIME DEFAULT (CURRENT_TIMESTAMP), ` +
        `"updated_at" DATETIME NULL)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_custom_payment_configs_grade_schoolYear" ON "custom_payment_configs" ("gradeId", "schoolYear")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_custom_payment_configs_remote_id" ON "custom_payment_configs" ("remote_id") WHERE "remote_id" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_custom_payment_configs_schoolYear" ON "custom_payment_configs" ("schoolYear")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_custom_payment_configs_gradeId" ON "custom_payment_configs" ("gradeId")`,
    );

    // 2) Colonne imputation_order sur payments (nom DB snake_case explicite).
    await this.addColumnIfMissing(
      queryRunner,
      "payments",
      "imputation_order",
      `"imputation_order" VARCHAR(24) NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_payments_imputation_order" ON "payments" ("imputation_order")`,
    );

    // 3) Backfill idempotent depuis le tag legacy [Imputation:ORDER].
    // COUNT= témoin (pattern 175/176/177).
    let backfilled = 0;
    try {
      const hasPayments = await queryRunner.hasTable("payments");
      const hasComment = hasPayments && (await queryRunner.hasColumn("payments", "comment"));
      const hasImputation = hasPayments && (await queryRunner.hasColumn("payments", "imputation_order"));
      if (hasComment && hasImputation) {
        for (const order of ImputationOrder1800000000000.ORDERS) {
          try {
            await queryRunner.query(
              `UPDATE "payments" SET "imputation_order" = ? WHERE ("imputation_order" IS NULL OR "imputation_order" = '') AND "comment" LIKE ?`,
              [order, `%[Imputation:${order}]%`] as never[],
            );
          } catch {
            /* best-effort par ordre */
          }
        }
        backfilled = await this.count(
          queryRunner,
          `SELECT COUNT(*) AS "n" FROM "payments" WHERE "imputation_order" IS NOT NULL AND "imputation_order" != ''`,
        );
      }
    } catch {
      /* backfill best-effort : la lecture legacy (repli tag) couvre le reste */
    }
    console.log(`[migration-180] backfill imputation_order: COUNT=${backfilled}`);

    // 4) Positions d'ordonnancement (défaut 0 = ordre d'insertion via id).
    await this.addColumnIfMissing(
      queryRunner,
      "tranch_config",
      "position",
      `"position" INTEGER NOT NULL DEFAULT (0)`,
    );
    await this.addColumnIfMissing(
      queryRunner,
      "fee_items",
      "position",
      `"position" INTEGER NOT NULL DEFAULT (0)`,
    );
    if (await queryRunner.hasTable("tranch_config")) {
      await queryRunner.query(
        `CREATE INDEX IF NOT EXISTS "IDX_tranch_config_position" ON "tranch_config" ("position")`,
      );
    }
    if (await queryRunner.hasTable("fee_items")) {
      await queryRunner.query(
        `CREATE INDEX IF NOT EXISTS "IDX_fee_items_position" ON "fee_items" ("position")`,
      );
    }
  }

  public async down(): Promise<void> {
    // Append-only : pas de rollback destructif.
  }
}
