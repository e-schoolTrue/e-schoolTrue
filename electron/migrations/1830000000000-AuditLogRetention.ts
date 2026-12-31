import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * AuditLogRetention1830000000000 — rétention journal d'activité (fenêtre 7j strict).
 * - Index `IDX_audit_log_createdAt` sur `audit_log(createdAt)` (idempotent) pour
 *   la purge glissante (DELETE WHERE createdAt < now-7j par chunks côté service,
 *   cutoff UTC explicite).
 * - B1 : la purge EXCLUT les logs `targetEntity = 'Student'` (signal de
 *   réinscription/changement de classe lu par `deleteYearRepartition` pour le
 *   tri origine/hérité) — rétention longue (plafond 100k lignes côté service).
 * - Append-only : jamais de DROP, jamais de NOT NULL sans DEFAULT.
 * - La purge des lignes >7j reste au service (`AuditLogService.purge()` au boot
 *   + fire-and-forget avant chaque `record()`), pas dans la migration (évite un
 *   verrou long pendant les migrations transactionnelles).
 */
export class AuditLogRetention1830000000000 implements MigrationInterface {
  name = "AuditLogRetention1830000000000";
  public readonly timestamp = 1830000000000;

  public async up(queryRunner: QueryRunner): Promise<void> {
    try {
      const has = await queryRunner.hasTable("audit_log").catch(() => false);
      if (!has) return;
      await queryRunner.query(
        `CREATE INDEX IF NOT EXISTS "IDX_audit_log_createdAt" ON "audit_log" ("createdAt")`
      );
    } catch {
      /* best-effort : l'init() service re-tente en IF NOT EXISTS */
    }
  }

  public async down(): Promise<void> {
    // Append-only : pas de rollback destructif.
  }
}
