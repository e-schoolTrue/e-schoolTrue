import { Repository } from "typeorm";
import { AuditLogEntity, AuditAction } from "../entities/audit-log";
import { AppDataSource } from "../../data-source";
import { logger } from "../utils/logger";

export const AUDIT_RETENTION_DAYS = 7;
const AUDIT_MAX_ROWS = 100_000;
// Actant : purge audit 7j acceptée (traçabilité review) — fenêtre glissante
// validée, signal Student exclu (B1), chunks 1000, fire-and-forget.
/**
 * B1 — Signal de réinscription préservé :
 * `YearRepartitionService.collectDeleteScope()` lit `audit_log` pour le tri
 * origine/hérité (targetEntity `Student`, summary `réinscri…` / `changement
 * de classe`, metadata schoolYear/prevSchoolYear). La purge glissante 7j
 * EXCLUT donc TOUS les logs `targetEntity = 'Student'` (granularité volontairement
 * large : tout log Student peut porter le signal, y compris les futurs motifs).
 * Ces lignes restent soumises à la RÉTENTION LONGUE = plafond `AUDIT_MAX_ROWS`
 * (écrêtage des plus anciennes dans `init()`, avec priorité aux non-Student).
 */
export const AUDIT_STUDENT_SIGNAL_ENTITY = 'Student';
/** Fragment WHERE d'exclusion du signal Student (purge 7j). Testé (B1). */
export const AUDIT_PURGE_EXCLUDE_STUDENT_SQL = `"targetEntity" != '${AUDIT_STUDENT_SIGNAL_ENTITY}'`;
/** Taille d'un chunk de purge (évite un verrou d'écriture long sur grosse table). */
export const AUDIT_PURGE_CHUNK = 1000;
/** Borne anti-boucle infinie si la table reste massivement hors fenêtre. */
const AUDIT_PURGE_MAX_ITERS = 1000;
export const AUDIT_RETENTION_INDEX_SQL =
    'CREATE INDEX IF NOT EXISTS "IDX_audit_log_createdAt" ON "audit_log" ("createdAt")';

/**
 * Fail-soft restore à froid (fix import sauvegarde) :
 * `LocalBackupService.replaceDbAndUploads()` fait `DataSource.destroy()` puis
 * le wrapper audit IPC (`protectedHandle` dans security.ts) tente un `record()`
 * sur connexion fermée → `TypeError: database connection is not open`
 * (Database.prepare → BetterSqlite3QueryRunner → EntityPersistExecutor).
 * `record()` ne doit JAMAIS throw : pendant `isRestoring` ou DB fermée on
 * met en file mémoire bornée (skip silencieux), flush best-effort au prochain
 * `record()`/`init()` une fois la DB rouverte (post-relaunch).
 */
const AUDIT_PENDING_MAX = 100;
const pendingAudits: AuditRecordInput[] = [];

export function isAuditRestoreInProgress(): boolean {
    try {
        const svc = (globalThis as unknown as { localBackupService?: unknown }).localBackupService as
            | { isRestoreInProgress?: () => unknown; isRestoringActive?: unknown; isRestoring?: unknown }
            | undefined;
        if (!svc) return false;
        if (typeof svc.isRestoreInProgress === 'function') {
            try { return !!svc.isRestoreInProgress(); } catch { return false; }
        }
        if (typeof svc.isRestoringActive === 'boolean') return svc.isRestoringActive;
        if (typeof (svc as { isRestoring?: unknown }).isRestoring === 'boolean') {
            return !!svc.isRestoring;
        }
        return false;
    } catch {
        return false;
    }
}

function isAuditDbOpen(): boolean {
    try {
        const ds = AppDataSource.getInstance() as unknown as { isInitialized?: unknown } | undefined;
        // `isInitialized === false` → destroy() post-restore. `undefined` (mocks
        // unitaires) → considéré ouvert pour ne pas casser les tests existants.
        if (!ds) return false;
        if (ds.isInitialized === false) return false;
        return true;
    } catch {
        return false;
    }
}

function toEntryShape(input: AuditRecordInput) {
    return {
        actorId: input.actor?.id ?? null,
        actorUsername: input.actor?.username ?? 'système',
        actorRole: input.actor?.role ?? null,
        action: input.action,
        targetEntity: input.targetEntity,
        targetId: input.targetId != null ? String(input.targetId) : null,
        summary: input.summary,
        diff: input.diff ?? null,
        metadata: input.metadata ?? null,
    };
}

/** File mémoire (bornée) — exposée pour tests. */
export function getPendingAuditCount(): number {
    return pendingAudits.length;
}

/** Vide la file mémoire — tests uniquement. */
export function clearPendingAuditsForTests(): void {
    pendingAudits.length = 0;
}

interface AuditRecordInput {
    action: AuditAction;
    targetEntity: string;
    targetId?: string | number | null;
    summary: string;
    diff?: { before?: unknown; after?: unknown };
    metadata?: Record<string, unknown>;
    actor?: { id: number; username: string; role: string; displayName?: string | null } | null;
}

interface AuditListParams {
    page?: number;
    pageSize?: number;
    filters?: {
        actorUserId?: number;
        action?: string;
        targetEntity?: string;
        from?: string | Date;
        to?: string | Date;
    };
}

/**
 * B2 — Référentiel UNIQUE = UTC explicite.
 * `audit_log.createdAt` est écrit par SQLite (`CURRENT_TIMESTAMP` = UTC) et
 * TypeORM persiste les `Date` en UTC ; le cutoff de rétention est donc calculé
 * et formaté en UTC (getters `getUTC*`). L'ancien formatage en heures locales
 * décalait la fenêtre de ±1-2h (jusqu'à purger trop tôt/trop tard selon TZ/DST).
 * Format SQLite `YYYY-MM-DD HH:MM:SS` (UTC, sans suffixe `Z`).
 */
function toSqliteDate(value: string | Date): string {
    if (value instanceof Date) {
        const pad = (n: number) => String(n).padStart(2, '0');
        return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())} ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`;
    }
    return value;
}

/**
 * Cutoff de rétention (fenêtre glissante 7 jours strict) en UTC explicite
 * (même référentiel que `toSqliteDate` et que `createdAt` SQLite).
 * Soustraction milliseconde (pas `setDate`) : insensible DST/TZ.
 * Testé avec TZ fixée (B2).
 */
export function getAuditRetentionCutoff(now: Date = new Date()): string {
    const cutoff = new Date(now.getTime() - AUDIT_RETENTION_DAYS * 86_400_000);
    return toSqliteDate(cutoff);
}

export class AuditLogService {
    private repo: Repository<AuditLogEntity> | null;

    constructor() {
        // Fail-soft : construit même quand la DB est fermée (post-destroy du
        // restore à froid) — `record()` résout le repo paresseusement.
        try {
            this.repo = AppDataSource.getInstance().getRepository(AuditLogEntity);
        } catch {
            this.repo = null;
        }
    }

    /**
     * Purge de la fenêtre glissante 7j strict : DELETE WHERE createdAt < now-7j
     * par chunks (jamais de verrou long). Best-effort : ne throw jamais,
     * sautée pendant restore/DB fermée. Cutoff UTC explicite (B2).
     * B1 : les logs `targetEntity = 'Student'` (signal de réinscription lu par
     * `deleteYearRepartition`) sont EXCLUS de la purge — ils relèvent de la
     * rétention longue (plafond `AUDIT_MAX_ROWS` dans `init()`).
     */
    async purge(): Promise<void> {
        try {
            if (isAuditRestoreInProgress() || !isAuditDbOpen()) return;
            let repo: Repository<AuditLogEntity> | null = this.repo;
            try {
                repo = AppDataSource.getInstance().getRepository(AuditLogEntity);
            } catch {
                repo = this.repo;
            }
            if (!repo) return;
            const cutoff = getAuditRetentionCutoff();
            for (let iter = 0; iter < AUDIT_PURGE_MAX_ITERS; iter++) {
                let affected = 0;
                try {
                    const res = await repo.createQueryBuilder()
                        .delete()
                        .where(
                            `"id" IN (SELECT "id" FROM "audit_log" WHERE "createdAt" < :cutoff AND ${AUDIT_PURGE_EXCLUDE_STUDENT_SQL} LIMIT ${AUDIT_PURGE_CHUNK})`,
                            { cutoff },
                        )
                        .execute();
                    affected = Number((res as { affected?: unknown } | undefined)?.affected ?? 0);
                    if (!Number.isFinite(affected)) affected = 0;
                } catch {
                    // Chunk en échec → abandon silencieux (l'audit ne casse jamais le flux).
                    return;
                }
                if (affected < AUDIT_PURGE_CHUNK) break;
            }
        } catch {
            /* swallow : la purge ne doit jamais faire échouer l'appelant */
        }
    }

    private async ensureRetentionIndex(repo: Repository<AuditLogEntity>): Promise<void> {
        try {
            const q = (repo as unknown as { query?: unknown }).query;
            if (typeof q === 'function') {
                await (repo as unknown as { query: (sql: string) => Promise<unknown> }).query(AUDIT_RETENTION_INDEX_SQL);
                return;
            }
        } catch { /* best-effort */ }
        try {
            const ds = AppDataSource.getInstance() as unknown as { query?: unknown };
            if (typeof ds.query === 'function') {
                await (ds as unknown as { query: (sql: string) => Promise<unknown> }).query(AUDIT_RETENTION_INDEX_SQL);
            }
        } catch { /* best-effort */ }
    }

    async record(input: AuditRecordInput): Promise<void> {
        // Fail-soft absolu : jamais de throw (le wrapper IPC loggait
        // "[Audit] Échec backup:confirmImport : TypeError database connection
        // is not open"). Pendant isRestoring / DB fermée → file mémoire.
        try {
            if (isAuditRestoreInProgress() || !isAuditDbOpen()) {
                if (pendingAudits.length < AUDIT_PENDING_MAX) pendingAudits.push({ ...input });
                return;
            }
            // Rétention 7j : purge asynchrone AVANT l'insert, fire-and-forget,
            // jamais bloquante, erreurs avalées (purge() ne throw jamais).
            try {
                void this.purge().catch(() => undefined);
            } catch { /* fire-and-forget : ignore */ }
            let repo = this.repo;
            try {
                repo = AppDataSource.getInstance().getRepository(AuditLogEntity);
            } catch {
                repo = this.repo;
            }
            if (!repo) {
                if (pendingAudits.length < AUDIT_PENDING_MAX) pendingAudits.push({ ...input });
                return;
            }
            const entry = repo.create(toEntryShape(input));
            await repo.save(entry);
            // Flush best-effort de la file (post-relaunch) — drop silencieux en échec.
            if (pendingAudits.length > 0 && !isAuditRestoreInProgress() && isAuditDbOpen()) {
                const batch = pendingAudits.splice(0, pendingAudits.length);
                for (const queued of batch) {
                    try {
                        const q = repo.create(toEntryShape(queued));
                        await repo.save(q);
                    } catch { /* drop : l'audit ne doit jamais casser le flux */ }
                }
            }
        } catch {
            try {
                if (pendingAudits.length < AUDIT_PENDING_MAX) pendingAudits.push({ ...input });
            } catch { /* OOM extrême : abandon silencieux */ }
            return;
        }
    }

    async list(params: AuditListParams): Promise<{ items: AuditLogEntity[]; total: number }> {
        const page = params.page ?? 1;
        const pageSize = params.pageSize ?? 20;
        const filters = params.filters ?? {};

        const repo = this.repo ?? AppDataSource.getInstance().getRepository(AuditLogEntity);
        const qb = repo.createQueryBuilder('audit_log');
        if (filters.actorUserId != null) {
            qb.andWhere('audit_log.actorId = :actorId', { actorId: filters.actorUserId });
        }
        if (filters.action) {
            qb.andWhere('audit_log.action = :action', { action: filters.action });
        }
        if (filters.targetEntity) {
            qb.andWhere('audit_log.targetEntity = :targetEntity', { targetEntity: filters.targetEntity });
        }
        if (filters.from) {
            qb.andWhere('audit_log.createdAt >= :from', { from: toSqliteDate(filters.from) });
        }
        if (filters.to) {
            qb.andWhere('audit_log.createdAt <= :to', { to: toSqliteDate(filters.to) });
        }
        qb.orderBy('audit_log.createdAt', 'DESC').addOrderBy('audit_log.id', 'DESC');
        qb.skip((page - 1) * pageSize).take(pageSize);

        const [items, total] = await qb.getManyAndCount();
        return { items, total };
    }

    async init(): Promise<void> {
        try {
            const repo = this.repo ?? AppDataSource.getInstance().getRepository(AuditLogEntity);
            // Index de rétention (idempotent, best-effort) puis purge 7j au boot.
            await this.ensureRetentionIndex(repo).catch(() => undefined);
            await this.purge().catch(() => undefined);

            const total = await repo.count();
            if (total > AUDIT_MAX_ROWS) {
                const excess = total - AUDIT_MAX_ROWS;
                const oldest = await repo.createQueryBuilder()
                    .orderBy('id', 'ASC')
                    .limit(excess)
                    .getMany();
                if (oldest.length > 0) {
                    // B1 (rétention longue) : l'écrêtage préserve le signal Student
                    // (réinscription/changement de classe) quand c'est possible —
                    // seules les plus anciennes NON-Student sont retirées. Si la
                    // fenêtre des plus anciennes est 100% Student, elle est
                    // conservée ce tour-ci (plafond appliqué aux tours suivants
                    // au fil des nouvelles écritures non-Student).
                    const evictable = (oldest as AuditLogEntity[]).filter(
                        (r) => (r as { targetEntity?: unknown })?.targetEntity !== AUDIT_STUDENT_SIGNAL_ENTITY,
                    );
                    const kept = oldest.length - evictable.length;
                    if (evictable.length > 0) {
                        await repo.remove(evictable as AuditLogEntity[]);
                    }
                    if (kept > 0) {
                        logger.info(`[AuditLogService] ${kept} log(s) Student conservé(s) (signal réinscription, rétention longue).`);
                    }
                }
            }

            logger.info(`[AuditLogService] Nettoyage effectué (rétention ${AUDIT_RETENTION_DAYS}j, max ${AUDIT_MAX_ROWS} lignes).`);
        } catch (error) {
            logger.error('[AuditLogService] Erreur lors du nettoyage des journaux d\'audit:', error);
        }
    }
}