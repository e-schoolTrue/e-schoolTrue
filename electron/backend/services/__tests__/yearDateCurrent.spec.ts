import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-year-date') },
}));

import { YearRepartitionService } from '../yearService';
import { AppDataSource } from '../../../data-source';

/**
 * RÈGLE DATE : en cours ssi today ∈ [start,end].
 * - today dans plage → courante (lecture pure, aucun save).
 * - today hors plages → null (vacances/inter-année, aucun fallback plus récente).
 * - setCurrent hors plage → refus YEAR_OUT_OF_RANGE (aucun save).
 * - boot/restore sans auto-promotion (ensure = lecture pure, aucun save).
 */
describe('YearService — règle date (en cours ssi today ∈ [start,end])', () => {
  let service: YearRepartitionService;
  let mockYearRepo: any;
  let mockDS: any;

  const mkYear = (over: any = {}) => ({
    id: 1,
    schoolYear: '2024-2025',
    periodConfigurations: [
      { name: 'Année', start: new Date('2024-09-01'), end: new Date('2025-06-30') },
    ],
    isCurrent: false,
    status: 'active',
    closedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockYearRepo = {
      findOne: vi.fn(),
      find: vi.fn().mockResolvedValue([]),
      save: vi.fn(async (e: any) => ({ ...e })),
      delete: vi.fn(),
      createQueryBuilder: vi.fn(),
    };
    mockDS = { isInitialized: true, getRepository: vi.fn(() => mockYearRepo) };
    vi.spyOn(AppDataSource, 'getInstance').mockReturnValue(mockDS as any);
    service = new YearRepartitionService();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. today dans plage → courante (lecture pure, aucun save)', async () => {
    mockYearRepo.find.mockResolvedValue([
      mkYear({ id: 1, schoolYear: '2024-2025', isCurrent: false }),
      mkYear({
        id: 2,
        schoolYear: '2025-2026',
        isCurrent: false,
        periodConfigurations: [{ name: 'Année', start: new Date('2025-09-01'), end: new Date('2026-06-30') }],
      }),
    ]);
    const cur = await service.getCurrentYearRepartition(new Date('2025-10-15'));
    expect(cur.success).toBe(true);
    expect(cur.data?.schoolYear).toBe('2025-2026');
    expect(mockYearRepo.save).not.toHaveBeenCalled();
  });

  it('2. today hors plages (vacances/inter-année) → null, aucun fallback plus récente, aucun save', async () => {
    mockYearRepo.find.mockResolvedValue([
      mkYear({ id: 1, schoolYear: '2024-2025', isCurrent: false }),
      mkYear({
        id: 2,
        schoolYear: '2025-2026',
        isCurrent: false,
        periodConfigurations: [{ name: 'Année', start: new Date('2025-09-01'), end: new Date('2026-06-30') }],
      }),
    ]);
    // Inter-année : 15 août 2025 entre 2024-2025 (fin 30/06) et 2025-2026 (début 01/09).
    const cur = await service.getCurrentYearRepartition(new Date('2025-08-15T12:00:00'));
    expect(cur.success).toBe(true);
    expect(cur.data).toBeNull();
    expect(mockYearRepo.save).not.toHaveBeenCalled();
  });

  it('3. setCurrent hors plage → refus YEAR_OUT_OF_RANGE (aucun save)', async () => {
    mockYearRepo.findOne.mockResolvedValue(mkYear({ id: 1, schoolYear: '2024-2025', status: 'active' }));
    const r = await service.setCurrentYearRepartition(1, new Date('2025-08-15T12:00:00'));
    expect(r.success).toBe(false);
    expect(r.error).toBe('YEAR_OUT_OF_RANGE');
    expect(mockYearRepo.save).not.toHaveBeenCalled();
  });

  it('3bis. setCurrent dans plage → OK', async () => {
    const target = mkYear({ id: 1, schoolYear: '2024-2025', status: 'active', isCurrent: false });
    mockYearRepo.findOne.mockResolvedValue(target);
    mockYearRepo.find.mockResolvedValue([{ ...target, isCurrent: true }]);
    const r = await service.setCurrentYearRepartition(1, new Date('2025-03-01T12:00:00'));
    expect(r.success).toBe(true);
    expect(r.data?.id).toBe(1);
  });

  it('4. boot sans auto-promotion : ensure() ne promeut jamais la plus récente hors plage', async () => {
    mockYearRepo.find.mockResolvedValue([
      mkYear({ id: 1, schoolYear: '2023-2024', isCurrent: false }),
      mkYear({
        id: 2,
        schoolYear: '2024-2025',
        isCurrent: false,
        periodConfigurations: [{ name: 'Année', start: new Date('2024-09-01'), end: new Date('2025-06-30') }],
      }),
    ]);
    // Boot en plein inter-année : aucune plage ne couvre → null, aucun save.
    const cur = await service.ensureOneCurrentAfterImport(new Date('2025-08-15T12:00:00'));
    expect(cur.success).toBe(true);
    expect(cur.data).toBeNull();
    expect(mockYearRepo.save).not.toHaveBeenCalled();
  });

  it('5. par niveau : plages distinctes → courante du niveau', async () => {
    mockYearRepo.find.mockResolvedValue([
      mkYear({
        id: 10,
        schoolYear: '2025-2026',
        level: 'PRIMAIRE',
        periodConfigurations: [{ name: 'Année', start: new Date('2025-09-01'), end: new Date('2026-06-30') }],
      }),
      mkYear({
        id: 11,
        schoolYear: '2025-2026',
        level: 'SECONDAIRE',
        periodConfigurations: [{ name: 'Année', start: new Date('2025-10-01'), end: new Date('2026-07-31') }],
      }),
    ]);
    // 15/09 : seul PRIMAIRE couvre.
    const prim = await service.getCurrentYearRepartition(new Date('2025-09-15T12:00:00'), 'PRIMAIRE');
    expect(prim.data?.schoolYear).toBe('2025-2026');
    const sec = await service.getCurrentYearRepartition(new Date('2025-09-15T12:00:00'), 'SECONDAIRE');
    expect(sec.data).toBeNull();
    expect(mockYearRepo.save).not.toHaveBeenCalled();
  });

  it('6. resolveTargetSchoolYear : explicite > date-dérivée, jamais isCurrent arbitraire', async () => {
    const { resolveTargetSchoolYear } = await import('../../lib/yearGuard');
    // Explicite prioritaire.
    expect(await resolveTargetSchoolYear('2024-2025')).toBe('2024-2025');
    // Sans explicite → canonique du jour (septembre → N-N+1), même si un flag isCurrent existe.
    mockYearRepo.findOne.mockResolvedValue({ schoolYear: '1999-2000', isCurrent: true });
    expect(await resolveTargetSchoolYear(undefined, new Date('2025-10-15'))).toBe('2025-2026');
    expect(await resolveTargetSchoolYear(undefined, new Date('2025-03-01'))).toBe('2024-2025');
  });
});
