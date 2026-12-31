/**
 * @vitest-environment node
 *
 * Cause racine backup-20261005 : après un restore/import, la DB restaurée gardait
 * l'ancien schéma jusqu'au prochain reboot — le clone échouait SCHEMA_INCOMPLETE
 * en exigeant un redémarrage manuel. Le fix rejoue les migrations pendantes
 * automatiquement après tout swap (runPostReplaceMigrations → runMigrationsSafely
 * sur la nouvelle DB), SANS redémarrage, et refuse proprement l'opération
 * (MIGRATION_FAILED + rollback vers la DB précédente si possible) en cas d'échec,
 * au lieu de laisser un schéma partiel silencieux.
 *
 * Couvre (mocks + copies /tmp uniquement, jamais la DB réelle) :
 * 1. restoreBackup succès → migrations rejouées, `migrated` remonté, relaunch, flag retombé.
 * 2. restoreBackup échec migrations → MIGRATION_FAILED, rollback tenté, aucun relaunch.
 * 3. confirmImport succès → `migrated` remonté.
 * 4. confirmImport échec migrations → MIGRATION_FAILED + rollback RÉEL (VRAI
 *    replaceDbAndUploads : la DB précédente est restaurée sur disque).
 * 5. Bonus stale-binary : isStaleBinaryForGaps / cloneSchemaIncompleteMessage —
 *    binaire antérieur aux migrations requises → "mettez à jour l'application".
 * 6. Boot : main.ts rejoue runMigrationsSafely à chaque démarrage sur la DB
 *    courante (ordre initialize → migrations → initializeServices, sans garde
 *    premier-lancement).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';

const electronState = vi.hoisted(() => ({
  userData: '',
  relaunch: vi.fn(),
  exit: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => electronState.userData),
    getVersion: vi.fn(() => '9.9.9-test'),
    get isPackaged() { return undefined; },
    relaunch: (...a: unknown[]) => (electronState.relaunch as (...x: unknown[]) => void)(...a),
    exit: (...a: unknown[]) => (electronState.exit as (...x: unknown[]) => void)(...a),
  },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  dialog: {
    showOpenDialog: vi.fn().mockResolvedValue({ canceled: true, filePaths: [] }),
    showSaveDialog: vi.fn().mockResolvedValue({ canceled: true }),
  },
  shell: { showItemInFolder: vi.fn() },
}));

const extractMock = vi.hoisted(() => vi.fn());
vi.mock('extract-zip', () => ({ default: (...a: unknown[]) => (extractMock as (...x: unknown[]) => Promise<void>)(...a) }));

import { LocalBackupService } from '../localBackupService';
import { AppDataSource } from '../../../data-source';
import {
  isStaleBinaryForGaps,
  cloneSchemaIncompleteMessage,
  KNOWN_MIGRATIONS,
} from '../../../migration-runner';

const FULL_TABLES = [
  'user', 't_student', 'payments', 'school', 'grade', 'course', 'year_repartition',
  'professors', 'absences', 'expenses', 'cash_registers', 'cash_movements',
  'payment_configs', 'payment_annual_config', 'grading_config', 'fee_items',
  'schedules', 'homework', 'audit_log', 'school_settings', 'class_room', 'branch',
  'teaching_assignment', 'grade_entry', 'calculated_grade',
];

const HEADER = Buffer.from('SQLite format 3\0');
/** Vrai header SQLite + remplissage discriminant (permet de prouver quel contenu est sur disque). */
async function writeRealDbFill(p: string, size: number, fill: number): Promise<void> {
  await fsp.writeFile(p, Buffer.concat([HEADER, Buffer.alloc(Math.max(0, size - HEADER.length), fill)]));
}
async function readDbBytes(p: string): Promise<Buffer> {
  return fsp.readFile(p);
}

function dbFile(): string { return path.join(electronState.userData, 'database.db'); }
function backupsDir(): string { return path.join(electronState.userData, 'backups'); }
function stagingDir(): string { return path.join(backupsDir(), 'staging'); }
async function flushImmediate(): Promise<void> { await new Promise<void>((r) => setImmediate(r)); }

/** État simulé de la connexion : destroy() → false, reinitialize() → true. */
const dsState = { open: true };
function mockDsLifecycle(queryImpl?: (sql: string) => Promise<unknown>) {
  const fakeDs = {
    get isInitialized() { return dsState.open; },
    destroy: vi.fn(async () => { dsState.open = false; }),
    query: vi.fn(async (sql: string) => (queryImpl ? queryImpl(sql) : [])),
  };
  vi.spyOn(AppDataSource, 'getInstance').mockImplementation(() => {
    if (!dsState.open) throw new Error('database connection is not open');
    return fakeDs as never;
  });
  vi.spyOn(AppDataSource, 'reinitialize').mockImplementation(async () => {
    dsState.open = true;
    return fakeDs as never;
  });
  return fakeDs;
}

let tmpRoot = '';
let svc: LocalBackupService;

beforeEach(async () => {
  tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'e-school-automigrate-'));
  electronState.userData = tmpRoot;
  electronState.relaunch.mockClear();
  electronState.exit.mockClear();
  extractMock.mockReset();
  extractMock.mockResolvedValue(undefined);
  dsState.open = true;
  delete process.env.VITE_DEV_SERVER_URL;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await writeRealDbFill(dbFile(), 8192, 0x41);
  await fsp.mkdir(path.join(tmpRoot, 'uploads'), { recursive: true });
  svc = new LocalBackupService();
  mockDsLifecycle();
  vi.spyOn(svc as unknown as { attachInspect: () => Promise<unknown> }, 'attachInspect')
    .mockResolvedValue({ tables: FULL_TABLES, userVersion: 7 });
  vi.spyOn(svc as unknown as { liveUserVersion: () => Promise<number | null> }, 'liveUserVersion')
    .mockResolvedValue(7);
  vi.spyOn(svc as unknown as { invalidateSyncCursors: () => Promise<void> }, 'invalidateSyncCursors')
    .mockResolvedValue(undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  delete process.env.VITE_DEV_SERVER_URL;
  await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
});

// ---------------------------------------------------------------------------
// 1. restore succès → migrations rejouées automatiquement, sans redémarrage
// ---------------------------------------------------------------------------

describe('restore → migrations rejouées automatiquement (sans redémarrage)', () => {
  it('restoreBackup rejoue les pendantes et remonte `migrated` (relaunch conservé)', async () => {
    const seedDb = path.join(tmpRoot, 'seed-new.db');
    await writeRealDbFill(seedDb, 8192, 0x43);
    extractMock.mockImplementation(async (_src: unknown, opts: { dir: string }) => {
      await fsp.mkdir(opts.dir, { recursive: true });
      await fsp.copyFile(seedDb, path.join(opts.dir, 'database.db'));
      await fsp.mkdir(path.join(opts.dir, 'uploads'), { recursive: true });
      await fsp.writeFile(path.join(opts.dir, 'uploads', 'doc.pdf'), 'doc');
    });
    const zipName = 'backup-20261005-120000.zip';
    await fsp.writeFile(path.join(backupsDir(), zipName), Buffer.alloc(1024, 0x0));
    vi.spyOn(svc, 'createBackup').mockResolvedValue({
      success: true,
      data: { id: 'pre-restore-1.zip', name: 'pre-restore-1.zip', createdAt: new Date().toISOString(), size: 1, reason: 'pre-restore', meta: null },
      error: null,
    });
    const migrate = vi.spyOn(
      svc as unknown as { runPostReplaceMigrations: () => Promise<{ ran: string[]; backupPath: string }> },
      'runPostReplaceMigrations',
    ).mockResolvedValue({ ran: ['ParentTable1790000000000', 'ImputationOrder1800000000000'], backupPath: '' });

    const res = await svc.restoreBackup(zipName, true, { acknowledgeMissingUploads: true, acknowledgeDowngrade: true });

    // La cause racine : le swap seul laissait l'ancien schéma — le rejeu est obligatoire.
    expect(migrate).toHaveBeenCalledTimes(1);
    expect(res.success).toBe(true);
    expect(res.data?.safetyBackup).toBe('pre-restore-1.zip');
    expect(res.data?.migrated).toEqual(['ParentTable1790000000000', 'ImputationOrder1800000000000']);
    expect(svc.isRestoringActive).toBe(false);
    await flushImmediate();
    expect(electronState.relaunch).toHaveBeenCalledTimes(1);
  });

  it('confirmImport rejoue les pendantes et remonte `migrated`', async () => {
    const work = await fsp.mkdtemp(path.join(stagingDir(), 'validate-'));
    const stagingDb = path.join(work, 'database.db');
    await writeRealDbFill(stagingDb, 8192, 0x43);
    await fsp.mkdir(path.join(work, 'uploads'), { recursive: true });
    vi.spyOn(svc, 'createBackup').mockResolvedValue({
      success: true,
      data: { id: 'pre-import-1.zip', name: 'pre-import-1.zip', createdAt: new Date().toISOString(), size: 1, reason: 'pre-import', meta: null },
      error: null,
    });
    const migrate = vi.spyOn(
      svc as unknown as { runPostReplaceMigrations: () => Promise<{ ran: string[]; backupPath: string }> },
      'runPostReplaceMigrations',
    ).mockResolvedValue({ ran: ['TeachingAssignmentSchoolYear1820000000000'], backupPath: '' });

    const res = await svc.confirmImport(stagingDb, true, { acknowledgeMissingUploads: true, acknowledgeDowngrade: true });

    expect(migrate).toHaveBeenCalledTimes(1);
    expect(res.success).toBe(true);
    expect(res.data?.migrated).toEqual(['TeachingAssignmentSchoolYear1820000000000']);
    expect(svc.isRestoringActive).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2-3. échec migrations → refus propre + rollback, jamais de schéma partiel
// ---------------------------------------------------------------------------

describe('échec migrations → refus propre (MIGRATION_FAILED) + rollback', () => {
  it('restoreBackup : migration en échec → MIGRATION_FAILED, rollback tenté, aucun relaunch', async () => {
    const seedDb = path.join(tmpRoot, 'seed-new.db');
    await writeRealDbFill(seedDb, 8192, 0x43);
    extractMock.mockImplementation(async (_src: unknown, opts: { dir: string }) => {
      await fsp.mkdir(opts.dir, { recursive: true });
      await fsp.copyFile(seedDb, path.join(opts.dir, 'database.db'));
      await fsp.mkdir(path.join(opts.dir, 'uploads'), { recursive: true });
    });
    const zipName = 'backup-20261005-120000.zip';
    await fsp.writeFile(path.join(backupsDir(), zipName), Buffer.alloc(1024, 0x0));
    vi.spyOn(svc, 'createBackup').mockResolvedValue({
      success: true,
      data: { id: 'pre-restore-9.zip', name: 'pre-restore-9.zip', createdAt: new Date().toISOString(), size: 1, reason: 'pre-restore', meta: null },
      error: null,
    });
    vi.spyOn(
      svc as unknown as { runPostReplaceMigrations: () => Promise<{ ran: string[]; backupPath: string }> },
      'runPostReplaceMigrations',
    ).mockRejectedValue(new Error('POST_VERIFY_FAILED: tranch_config.position manquante (migration 180 non jouée ?)'));
    const rollback = vi.spyOn(
      svc as unknown as { rollbackToSafetyBackup: (id: string) => Promise<boolean> },
      'rollbackToSafetyBackup',
    ).mockResolvedValue(true);

    const res = await svc.restoreBackup(zipName, true, { acknowledgeMissingUploads: true, acknowledgeDowngrade: true });

    expect(res.success).toBe(false);
    expect(res.error).toBe('MIGRATION_FAILED');
    expect(String(res.message)).toMatch(/DB précédente restaurée/);
    expect(String(res.message)).toMatch(/schéma partiel/);
    expect(rollback).toHaveBeenCalledWith('pre-restore-9.zip');
    expect(svc.isRestoringActive).toBe(false);
    await flushImmediate();
    expect(electronState.relaunch).not.toHaveBeenCalled();
    expect(electronState.exit).not.toHaveBeenCalled();
  });

  it('confirmImport : migration en échec → rollback RÉEL (DB précédente restaurée sur disque)', async () => {
    // DB live = "précédente" (marqueur 0x42) ; staging = "nouvelle" (marqueur 0x43).
    await writeRealDbFill(dbFile(), 8192, 0x42);
    const previousBytes = await readDbBytes(dbFile());
    const work = await fsp.mkdtemp(path.join(stagingDir(), 'validate-'));
    const stagingDb = path.join(work, 'database.db');
    await writeRealDbFill(stagingDb, 8192, 0x43);
    await fsp.mkdir(path.join(work, 'uploads'), { recursive: true });
    await fsp.writeFile(path.join(work, 'uploads', 'new.pdf'), 'new');
    // Safety zip réel sur disque (contenu servi par extract mocké) : la
    // "précédente" (0x42) — le rollback doit la remettre en place.
    const safetySeed = path.join(tmpRoot, 'safety-prev.db');
    await writeRealDbFill(safetySeed, 8192, 0x42);
    const newSeed = path.join(tmpRoot, 'seed-new.db');
    await writeRealDbFill(newSeed, 8192, 0x43);
    extractMock.mockImplementation(async (src: unknown, opts: { dir: string }) => {
      await fsp.mkdir(opts.dir, { recursive: true });
      const isSafety = String(src).includes('pre-import-rollback.zip');
      await fsp.copyFile(isSafety ? safetySeed : newSeed, path.join(opts.dir, 'database.db'));
      await fsp.mkdir(path.join(opts.dir, 'uploads'), { recursive: true });
      await fsp.writeFile(path.join(opts.dir, 'uploads', 'doc.pdf'), isSafety ? 'prev' : 'new');
    });
    const safetyZip = path.join(backupsDir(), 'pre-import-rollback.zip');
    await fsp.writeFile(safetyZip, Buffer.alloc(512, 0x0));
    vi.spyOn(svc, 'createBackup').mockResolvedValue({
      success: true,
      data: { id: 'pre-import-rollback.zip', name: 'pre-import-rollback.zip', createdAt: new Date().toISOString(), size: 1, reason: 'pre-import', meta: null },
      error: null,
    });
    // Échec migrations (stub) ; rollback RÉEL (VRAI replaceDbAndUploads).
    vi.spyOn(
      svc as unknown as { runPostReplaceMigrations: () => Promise<{ ran: string[]; backupPath: string }> },
      'runPostReplaceMigrations',
    ).mockRejectedValue(new Error('POST_VERIFY_FAILED: payments.imputation_order manquante (migration 180 non jouée ?)'));

    const res = await svc.confirmImport(stagingDb, true, { acknowledgeMissingUploads: true, acknowledgeDowngrade: true });

    expect(res.success).toBe(false);
    expect(res.error).toBe('MIGRATION_FAILED');
    // Le swap initial avait mis la "nouvelle" (0x43) ; le rollback remet la précédente.
    expect(await readDbBytes(dbFile())).toEqual(previousBytes);
    expect(svc.isRestoringActive).toBe(false);
    await flushImmediate();
    expect(electronState.relaunch).not.toHaveBeenCalled();
    // Aucun workDir rollback-* orphelin.
    const stagingLeft = await fsp.readdir(stagingDir());
    expect(stagingLeft.filter((e) => e.startsWith('rollback-'))).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 5. bonus stale-binary : "mettez à jour l'application" au lieu de "redémarrez"
// ---------------------------------------------------------------------------

describe('stale-binary : binaire antérieur aux migrations requises', () => {
  it('KNOWN_MIGRATIONS couvre 170→183 (référence du binaire courant)', () => {
    expect(KNOWN_MIGRATIONS.length).toBeGreaterThanOrEqual(14);
    expect(Math.max(...KNOWN_MIGRATIONS.map((m) => m.timestamp))).toBe(1830000000000);
  });

  it('gaps connus du binaire (migration 180) → pas de stale, message auto sans "redémarrez"', () => {
    const gaps = ['tranch_config.position manquante (migration 180)'];
    expect(isStaleBinaryForGaps(gaps)).toBe(false);
    const msg = cloneSchemaIncompleteMessage(gaps);
    expect(msg).toContain('tranch_config.position');
    expect(msg).toMatch(/aucun fallback legacy appliqué/);
    expect(msg).toMatch(/automatiquement/);
    expect(msg).not.toMatch(/redémarrez/);
    expect(msg).not.toMatch(/mettez à jour/);
  });

  it('gaps au-delà du binaire (migration 999) → stale, "mettez à jour l\'application"', () => {
    const gaps = ['x.y manquante (migration 999)'];
    expect(isStaleBinaryForGaps(gaps)).toBe(true);
    const msg = cloneSchemaIncompleteMessage(gaps);
    expect(msg).toMatch(/mettez à jour l'application/);
    expect(msg).not.toMatch(/redémarrez/);
  });

  it('sans numéro exploitable → jamais de faux "mettez à jour"', () => {
    expect(isStaleBinaryForGaps([])).toBe(false);
    expect(isStaleBinaryForGaps(['schéma bizarre sans référence'])).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 6. boot : runMigrationsSafely tourne à chaque démarrage sur la DB courante
// ---------------------------------------------------------------------------

describe('boot : runMigrationsSafely à chaque démarrage (DB courante)', () => {
  it('main.ts : initialize → runMigrationsSafely(DB courante) → initializeServices (sans garde premier-lancement)', () => {
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'main.ts'), 'utf8');
    const idxInit = mainSrc.indexOf('await AppDataSource.initialize');
    const idxMig = mainSrc.indexOf('runMigrationsSafely(ds, dbPath)');
    // Appel dans startApplication (après la définition `export function initializeServices()`).
    const idxSvc = mainSrc.indexOf('initializeServices();', idxMig);
    expect(idxInit, 'initialize présent').toBeGreaterThanOrEqual(0);
    expect(idxMig, 'runMigrationsSafely présent').toBeGreaterThanOrEqual(0);
    expect(idxSvc, 'initializeServices présent').toBeGreaterThanOrEqual(0);
    expect(idxInit, 'migrations après initialize').toBeLessThan(idxMig);
    expect(idxMig, 'services après migrations').toBeLessThan(idxSvc);
    // DB courante : chemin de la DataSource, repli userData/database.db — jamais un staging.
    expect(mainSrc).toContain(`path.join(app.getPath('userData'), 'database.db')`);
    // Étape [2b/4] non conditionnée au premier lancement (rejoue les pendantes à chaque boot,
    // y compris après un restore qui a remis un schéma ancien).
    const bootBlock = mainSrc.slice(idxInit, idxSvc);
    expect(bootBlock).toMatch(/\[2b\/4\] Migrations sécurisées/);
    expect(bootBlock).not.toMatch(/if\s*\(\s*isFirstLaunch\s*\)/);
  });
});
