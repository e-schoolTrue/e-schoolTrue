import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-uploads') },
}));

import { YearRepartitionService } from '../yearService';
import { AppDataSource } from '../../../data-source';

/**
 * Pré-vol schéma du clone configs-only :
 * si getCloneSchemaGaps(ds) retourne des gaps non vides (ex. tranch_config.position
 * manquante), cloneYearConfigs doit refuser AVANT toute écriture :
 * success=false, error=SCHEMA_INCOMPLETE, sans transaction, sans création
 * de l'année cible, sans fallbackUsage.
 *
 * Note : les mocks mockDS existants n'exposent pas `query`, donc
 * getCloneSchemaGaps retourne [] (sonde best-effort). Ce spec fournit
 * explicitement `query` pour simuler le schéma incomplet.
 * Mocks uniquement — jamais la DB réelle.
 */
describe('YearService — clone refusé si schéma incomplet (SCHEMA_INCOMPLETE)', () => {
  let service: YearRepartitionService;
  let mockYearRepo: any;
  let mockDS: any;
  let store: Record<string, any[]>;

  const mkYear = (over: any = {}) => ({
    id: 1,
    schoolYear: '2025-2026',
    periodConfigurations: [{ name: 'T1', start: new Date('2025-09-01'), end: new Date('2026-06-30') }],
    isCurrent: false,
    status: 'active',
    closedAt: null,
    ...over,
  });

  const repoFor = (entity: any) => {
    const name = entity?.name ?? String(entity ?? 'unknown');
    if (name === 'YearRepartitionEntity') return mockYearRepo;
    const rows = store[name] ?? [];
    return {
      find: vi.fn(async (opts: any = {}) => {
        const where = opts?.where;
        if (where?.schoolYear) return rows.filter((r) => r.schoolYear === where.schoolYear);
        return [...rows];
      }),
      count: vi.fn(async (opts: any = {}) => {
        const where = opts?.where;
        if (where?.schoolYear) return rows.filter((r) => r.schoolYear === where.schoolYear).length;
        return rows.length;
      }),
      save: vi.fn(async (e: any) => {
        const saved = { ...e, id: e.id ?? Math.floor(Math.random() * 100000) + 10 };
        rows.push(saved);
        return saved;
      }),
    } as any;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    store = {
      PaymentConfigEntity: [],
      PaymentAnnualConfigEntity: [],
      TranchConfigEntity: [],
      TrancheEntryEntity: [],
      GradingConfigEntity: [],
      EvaluationCategoryEntity: [],
      FeeItemEntity: [],
      YearRepartitionEntity: [],
    };
    mockYearRepo = {
      findOne: vi.fn(async ({ where }: any) => {
        if (where?.id === 1) return mkYear();
        if (where?.schoolYear === '2026-2027') return null;
        return null;
      }),
      find: vi.fn(async () => []),
      save: vi.fn(async (e: any) => ({ ...e, id: e.id ?? 2 })),
    };
    const manager = { getRepository: vi.fn((e: any) => repoFor(e)) };
    mockDS = {
      getRepository: vi.fn((e: any) => repoFor(e)),
      transaction: vi.fn(async (cb: any) => cb(manager)),
      // Sonde schéma : tranch_config.position manquante (migration 180 non jouée),
      // tout le reste à jour, table custom_payment_configs présente.
      query: vi.fn(async (sql: string) => {
        if (typeof sql === 'string' && sql.includes('PRAGMA table_info("tranch_config")')) {
          return [{ name: 'id' }, { name: 'schoolYear' }];
        }
        if (typeof sql === 'string' && sql.includes('PRAGMA table_info')) {
          return [{ name: 'id' }, { name: 'schoolYear' }, { name: 'position' }];
        }
        if (typeof sql === 'string' && sql.includes('sqlite_master')) {
          return [{ name: 'custom_payment_configs' }];
        }
        return [];
      }),
    };
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDS as any);
    service = new YearRepartitionService();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('cloneYearConfigs avec gap tranch_config.position → SCHEMA_INCOMPLETE, sans transaction / sans année cible / sans fallbackUsage', async () => {
    // Source non vide pour prouver que le refus vient du pré-vol schéma,
    // pas d'une source vide.
    store.PaymentConfigEntity = [{ id: 10, schoolYear: '2025-2026', classId: '1', annualAmount: 100 }];

    const r = await service.cloneYearConfigs({ fromId: 1, newSchoolYear: '2026-2027' });

    expect(r.success).toBe(false);
    expect(r.error).toBe('SCHEMA_INCOMPLETE');
    expect(String(r.message)).toMatch(/tranch_config\.position/);
    // Aucune écriture : ni transaction, ni création de l'année cible.
    expect(mockDS.transaction).not.toHaveBeenCalled();
    expect(mockYearRepo.save).not.toHaveBeenCalled();
    // SANS fallbackUsage : data nulle, aucun usage fallback tracé ou warné.
    expect(r.data).toBeNull();
    expect(JSON.stringify(r)).not.toMatch(/fallbackUsage/);
    expect(String(r.message)).toMatch(/aucun fallback legacy appliqué/);
    const warned = (console.warn as any).mock.calls.flat().join(' ');
    expect(warned).not.toMatch(/fallback legacy/);
  });
});
