import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * TeachingAssignmentSchoolYear1820000000000 — scoping annuel des affectations profs.
 * - teaching_assignment : ADD COLUMN schoolYear VARCHAR(9) NULL + INDEX (idempotent).
 * - Backfill (legacy → année porteuse, jamais de NULL résiduel qui fausserait
 *   le STRICT du dashboard) : année non-courante la plus récente de
 *   year_repartition, repli année max de T_student, repli '2025-2026'.
 *   Les lignes déjà tamponnées sont inchangées.
 * - Normalisation civile "2026" -> canonique via règle mois>=9 (comme 173).
 * Règles : ADD COLUMN si manquante, jamais de DROP, jamais de NOT NULL sans DEFAULT.
 */
export class TeachingAssignmentSchoolYear1820000000000 implements MigrationInterface {
  name = "TeachingAssignmentSchoolYear1820000000000";
  public readonly timestamp = 1820000000000;

  private async addColumnIfMissing(q: QueryRunner, table: string, column: string, definition: string): Promise<void> {
    if (!(await q.hasColumn(table, column))) {
      await q.query(`ALTER TABLE "${table}" ADD COLUMN ${definition}`);
    }
  }

  private async resolveBackfillYear(q: QueryRunner): Promise<string> {
    // 1) Année non-courante la plus récente de year_repartition.
    try {
      const hasYearTable = await q.hasTable("year_repartition").catch(() => false);
      if (hasYearTable && (await q.hasColumn("year_repartition", "schoolYear").catch(() => false))) {
        const rows: Array<{ v: string | null }> = await q
          .query(`SELECT "schoolYear" AS "v" FROM "year_repartition" WHERE COALESCE("isCurrent", 0) = 0 AND "schoolYear" IS NOT NULL AND TRIM("schoolYear") != '' ORDER BY "schoolYear" DESC LIMIT 1`)
          .catch(() => []);
        const v = rows?.[0]?.v != null ? String(rows[0].v).trim() : "";
        if (/^\d{4}-\d{4}$/.test(v)) return v;
      }
    } catch { /* repli */ }
    // 2) Année max portée par les élèves.
    try {
      const hasStudent = await q.hasTable("T_student").catch(() => false);
      if (hasStudent && (await q.hasColumn("T_student", "schoolYear").catch(() => false))) {
        const rows: Array<{ v: string | null }> = await q
          .query(`SELECT MAX("schoolYear") AS "v" FROM "T_student" WHERE "schoolYear" IS NOT NULL AND TRIM("schoolYear") != ''`)
          .catch(() => []);
        const v = rows?.[0]?.v != null ? String(rows[0].v).trim() : "";
        if (/^\d{4}-\d{4}$/.test(v)) return v;
      }
    } catch { /* repli */ }
    // 3) Dernier repli déterministe (contexte 2025-2026 → 2026-2027).
    return "2025-2026";
  }

  private async normalizeCivil(q: QueryRunner): Promise<void> {
    try {
      if (!(await q.hasColumn("teaching_assignment", "schoolYear"))) return;
      const rows: Array<{ id: number; v: string | null }> = await q.query(
        `SELECT "id", "schoolYear" AS "v" FROM "teaching_assignment" WHERE "schoolYear" IS NOT NULL AND TRIM("schoolYear") != ''`
      );
      const mo = new Date().getMonth();
      for (const r of rows) {
        const s = String(r.v ?? "").trim();
        if (!s || /^\d{4}-\d{4}$/.test(s)) continue;
        const civil = /^(\d{4})$/.exec(s);
        if (civil) {
          const y = Number(civil[1]);
          const canon = mo >= 8 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
          await q.query(`UPDATE "teaching_assignment" SET "schoolYear" = ? WHERE "id" = ?`, [canon, r.id]);
        }
      }
    } catch { /* best-effort */ }
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    await this.addColumnIfMissing(queryRunner, "teaching_assignment", "schoolYear", `"schoolYear" VARCHAR(9) NULL`);
    await this.normalizeCivil(queryRunner);
    // Backfill legacy NULL/vide → année porteuse (les tamponnées restent intactes).
    const target = await this.resolveBackfillYear(queryRunner);
    try {
      await queryRunner.query(
        `UPDATE "teaching_assignment" SET "schoolYear" = ? WHERE ("schoolYear" IS NULL OR TRIM("schoolYear") = '') AND "deleted_at" IS NULL`,
        [target]
      );
    } catch { /* best-effort */ }
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_teaching_assignment_schoolYear" ON "teaching_assignment" ("schoolYear")`
    );
  }

  public async down(): Promise<void> {
    // Append-only : pas de rollback destructif.
  }
}
