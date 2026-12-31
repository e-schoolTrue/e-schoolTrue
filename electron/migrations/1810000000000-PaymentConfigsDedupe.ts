import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * PaymentConfigsDedupe1810000000000 — déduplique payment_configs par
 * (TRIM(classId), TRIM(schoolYear)) puis pose l'unicité partielle.
 *
 * Contexte (doublons silencieux) : saveConfig faisait findOne({ classId })
 * sans scope année → 2 lignes (classe, année) coexistaient, soldes et
 * copies non déterministes. Contrat cible : 1 ligne par (classe, année).
 *
 * Contenu (idempotent, append-only, sans break) :
 * 1. Normalisation whitespace : classId = TRIM(classId),
 *    schoolYear = TRIM(schoolYear) (NULL préservé, '' → NULL).
 * 2. Dédupe par groupe (TRIM(classId), TRIM(schoolYear)) sur les lignes à
 *    schoolYear non vide : garde le canon (1 ligne, la plus récente —
 *    max(updated_at/updatedAt si colonne présente, sinon max(id))),
 *    supprime les doublons (DELETE par id).
 * 3. CREATE UNIQUE INDEX IF NOT EXISTS "UQ_payment_configs_class_schoolYear"
 *    ON "payment_configs" ("classId", "schoolYear")
 *    WHERE "schoolYear" IS NOT NULL (NULL legacy exclus, pattern 180).
 *
 * Règles : jamais de DROP TABLE/COLUMN, jamais de NOT NULL sans DEFAULT,
 * down() no-op (append-only). Suit le pattern 174/177/179/180.
 */
export class PaymentConfigsDedupe1810000000000 implements MigrationInterface {
  name = "PaymentConfigsDedupe1810000000000";
  public readonly timestamp = 1810000000000;

  private async count(q: QueryRunner, sql: string, params: unknown[] = []): Promise<number> {
    try {
      const rows = (await q.query(sql, params as never[])) as Array<{ n: number }>;
      return Number(rows?.[0]?.n ?? -1);
    } catch {
      return -1;
    }
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable("payment_configs"))) return;
    const hasClassId = await queryRunner.hasColumn("payment_configs", "classId");
    const hasSchoolYear = await queryRunner.hasColumn("payment_configs", "schoolYear");
    if (!hasClassId || !hasSchoolYear) return;

    // 1) Normalisation whitespace (best-effort, jamais de NULL forcé sur classId).
    try {
      await queryRunner.query(
        `UPDATE "payment_configs" SET "classId" = TRIM("classId") WHERE "classId" IS NOT NULL AND "classId" != TRIM("classId")`,
      );
    } catch { /* best-effort */ }
    try {
      await queryRunner.query(
        `UPDATE "payment_configs" SET "schoolYear" = NULL WHERE "schoolYear" IS NOT NULL AND TRIM("schoolYear") = ''`,
      );
    } catch { /* best-effort */ }
    try {
      await queryRunner.query(
        `UPDATE "payment_configs" SET "schoolYear" = TRIM("schoolYear") WHERE "schoolYear" IS NOT NULL AND "schoolYear" != TRIM("schoolYear")`,
      );
    } catch { /* best-effort */ }

    // 2) Dédupe par (TRIM(classId), TRIM(schoolYear)), schoolYear non NULL uniquement.
    // Colonne d'horodatage si présente (max = plus récent gardé), sinon max(id).
    let orderCol: string | null = null;
    try {
      for (const c of ["updated_at", "updatedAt", "updated_at ", "created_at"]) {
        const col = c.trim();
        // eslint-disable-next-line no-await-in-loop
        if (await queryRunner.hasColumn("payment_configs", col)) {
          if (col === "updated_at" || col === "updatedAt") { orderCol = col; break; }
          if (!orderCol) orderCol = col;
        }
      }
    } catch { orderCol = null; }

    let deduped = 0;
    try {
      const groups: Array<{ ck: string; syk: string; n: number }> = await queryRunner.query(
        `SELECT TRIM("classId") AS "ck", TRIM("schoolYear") AS "syk", COUNT(*) AS "n" FROM "payment_configs" WHERE "schoolYear" IS NOT NULL AND TRIM("schoolYear") != '' AND "classId" IS NOT NULL GROUP BY TRIM("classId"), TRIM("schoolYear") HAVING COUNT(*) > 1`,
      );
      for (const g of groups ?? []) {
        const ck = String((g as any)?.ck ?? "");
        const syk = String((g as any)?.syk ?? "");
        if (!ck || !syk) continue;
        // Lignes du groupe, plus récent d'abord.
        // eslint-disable-next-line no-await-in-loop
        const rows: Array<{ id: number }> = await queryRunner.query(
          orderCol
            ? `SELECT "id" FROM "payment_configs" WHERE TRIM("classId") = ? AND TRIM("schoolYear") = ? ORDER BY "${orderCol}" DESC, "id" DESC`
            : `SELECT "id" FROM "payment_configs" WHERE TRIM("classId") = ? AND TRIM("schoolYear") = ? ORDER BY "id" DESC`,
          [ck, syk] as never[],
        );
        if (!Array.isArray(rows) || rows.length < 2) continue;
        const [, ...dupes] = rows.map((r) => Number((r as any)?.id)).filter((v) => Number.isFinite(v));
        for (const id of dupes) {
          try {
            // eslint-disable-next-line no-await-in-loop
            await queryRunner.query(`DELETE FROM "payment_configs" WHERE "id" = ?`, [id] as never[]);
            deduped++;
          } catch { /* best-effort par ligne */ }
        }
      }
    } catch { /* best-effort : la pose d'index ci-dessous reste tentée */ }
    console.log(`[migration-181] dedupe payment_configs (classId,schoolYear): supprimés=${deduped}`);

    // 3) Unicité partielle (NULL exclus — legacy sans année jamais bloqué).
    try {
      await queryRunner.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_payment_configs_class_schoolYear" ON "payment_configs" ("classId", "schoolYear") WHERE "schoolYear" IS NOT NULL`,
      );
    } catch (e) {
      // Doublon résiduel (concurrence ou groupe non couvert) : log, jamais de crash boot.
      console.warn(`[migration-181] pose UQ_payment_configs_class_schoolYear ignorée: ${(e as Error)?.message ?? e}`);
    }

    const remaining = await this.count(
      queryRunner,
      `SELECT COUNT(*) AS "n" FROM "payment_configs" WHERE "schoolYear" IS NOT NULL`,
    );
    console.log(`[migration-181] payment_configs avec schoolYear: COUNT=${remaining}`);
  }

  public async down(): Promise<void> {
    // Append-only : pas de rollback destructif.
  }
}
