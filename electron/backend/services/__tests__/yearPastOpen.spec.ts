import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-year-past-open') },
}));

import { YearRepartitionService } from '../yearService';
import { AppDataSource } from '../../../data-source';
import { requireYearWritable, hasOpenYear } from '../../lib/yearGuard';

/**
 * RÈGLE CLÔTURE — passée non clôturée (choix `docs/year-closure-rule.md`) :
 * - close → écritures refusées (YEAR_CLOSED),
 * - reopen → écritures de nouveau autorisées,
 * - année passée (`end < today`) au `status` ouvert → écriture AUTORISÉE
 *   (seul `status === 'closed'` fait foi ; warning porté par l'UI).
 */
describe('YearService — règle passée ouverte (close → refus, reopen → OK, passée active → OK)', () => {
  let service: YearRepartitionService;
  let mockYearRepo: any;

  const day = 86_400_000;
  const now = Date.now();
  // Année passée : fin il y a plus d'un an, jamais clôturée.
  const pastPeriods = [{ name: 'T1', start: new Date(now - 700 * day), end: new Date(now - 400 * day) }];
  // Année couvrant today (verrou global levé).
  const currentPeriods = [{ name: 'T1', start: new Date(now - 60 * day), end: new Date(now + 200 * day) }];

  // Référence mutable : close/reopen la mutent via save (même objet).
  let pastYear: any;
  const currentYear: any = {
    id: 2,
    schoolYear: '2026-2027',
    periodConfigurations: currentPeriods,
    isCurrent: true,
    status: 'active',
    closedAt: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    pastYear = {
      id: 1,
      schoolYear: '2022-2023',
      periodConfigurations: pastPeriods,
      isCurrent: false,
      status: 'active',
      closedAt: null,
    };
    mockYearRepo = {
      findOne: vi.fn(async ({ where }: any) => {
        if (where?.id === 1) return pastYear;
        if (where?.id === 2) return currentYear;
        if (where?.schoolYear === '2022-2023') return pastYear;
        if (where?.schoolYear === '2026-2027') return currentYear;
        if (where?.isCurrent === true) return currentYear;
        return null;
      }),
      findOneBy: vi.fn(async ({ id }: any) => (id === 1 ? pastYear : null)),
      find: vi.fn(async () => [pastYear, currentYear]),
      save: vi.fn(async (e: any) => ({ ...e })),
      delete: vi.fn(async () => ({ affected: 1 })),
    };
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue({
      isInitialized: true,
      getRepository: vi.fn(() => mockYearRepo),
    } as any);
    service = new YearRepartitionService();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passée non clôturée → écriture autorisée (forced=false) malgré end < today', async () => {
    expect(await hasOpenYear()).toBe(true);
    const r = await requireYearWritable({ schoolYear: '2022-2023', actorRole: 'comptable' });
    expect(r).toEqual({ schoolYear: '2022-2023', forced: false });
  });

  it('cycle : close → écritures refusées, reopen → autorisées', async () => {
    // Avant clôture : autorisée (règle passée ouverte).
    await expect(requireYearWritable({ schoolYear: '2022-2023' })).resolves.toMatchObject({ forced: false });

    const closed = await service.closeYear(1);
    expect(closed.success).toBe(true);
    expect(pastYear.status).toBe('closed');

    await expect(requireYearWritable({ schoolYear: '2022-2023', actorRole: 'comptable' })).rejects.toThrow(/YEAR_CLOSED/);
    await expect(requireYearWritable({ schoolYear: '2022-2023', actorRole: 'admin' })).rejects.toThrow(/YEAR_CLOSED/);
    const upd = await service.updateYearRepartition(1, { schoolYear: '2022-2023' } as any);
    expect(upd.success).toBe(false);
    expect(upd.error).toBe('YEAR_CLOSED');

    const reopened = await service.reopenYear(1);
    expect(reopened.success).toBe(true);
    expect(pastYear.status).toBe('active');
    expect(pastYear.closedAt).toBeNull();

    await expect(requireYearWritable({ schoolYear: '2022-2023' })).resolves.toMatchObject({ forced: false });
  });

  it('passée déjà clôturée → YEAR_CLOSED direct (update + garde)', async () => {
    pastYear.status = 'closed';
    await expect(requireYearWritable({ schoolYear: '2022-2023' })).rejects.toThrow(/YEAR_CLOSED/);
    const upd = await service.updateYearRepartition(1, { schoolYear: '2022-2023' } as any);
    expect(upd.error).toBe('YEAR_CLOSED');
  });
});
