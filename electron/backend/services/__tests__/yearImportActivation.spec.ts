import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/e-school-test-uploads') },
}));

import { YearRepartitionService } from '../yearService';
import { AppDataSource } from '../../../data-source';

/**
 * RÈGLE DATE (remplace l'activation auto historique) :
 * - today dans plage → courante (lecture pure, AUCUN save).
 * - today hors plages → null (vacances/inter-année, AUCUN fallback plus récente, AUCUN save).
 * - >1 isCurrent (merge) → flags ignorés, seule la couvrante par date fait foi.
 * - Tout clôturé / vide → null (lecture seule correcte).
 * - ensureOneCurrentAfterImport() = lecture pure neutralisée (boot [3a/4], sans auto-promotion).
 * Jamais de création (MANUAL_ONLY : aucun save pour flag isCurrent).
 */
describe('Import backup — règle date (sans auto-promotion)', () => {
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

  it('1. today dans plage → couvrante (lecture pure, aucun save)', async () => {
    mockYearRepo.find.mockResolvedValue([
      mkYear({ id: 1, schoolYear: '2024-2025', isCurrent: false, status: 'active' }),
      mkYear({
        id: 2,
        schoolYear: '2025-2026',
        isCurrent: false,
        status: 'active',
        periodConfigurations: [{ name: 'Année', start: new Date('2025-09-01'), end: new Date('2026-06-30') }],
      }),
    ]);
    const cur = await service.getCurrentYearRepartition(new Date('2025-10-01'));
    expect(cur.success).toBe(true);
    expect(cur.data?.schoolYear).toBe('2025-2026');
    expect(mockYearRepo.save).not.toHaveBeenCalled();
  });

  it('2. flags isCurrent ignorés : seule la couvrante par date fait foi (aucun save)', async () => {
    const y1 = mkYear({ id: 1, schoolYear: '2024-2025', isCurrent: true, status: 'active' });
    const y2 = mkYear({
      id: 2,
      schoolYear: '2025-2026',
      isCurrent: true,
      status: 'active',
      periodConfigurations: [{ name: 'Année', start: new Date('2025-09-01'), end: new Date('2026-06-30') }],
    });
    mockYearRepo.find.mockResolvedValue([y1, y2]);
    const cur = await service.getCurrentYearRepartition(new Date('2025-10-01'));
    expect(cur.success).toBe(true);
    expect(cur.data?.schoolYear).toBe('2025-2026');
    expect(mockYearRepo.save).not.toHaveBeenCalled();
  });

  it('3. tout clôturé → null (lecture seule correcte, pas d’activation forcée)', async () => {
    mockYearRepo.find.mockResolvedValue([
      mkYear({ id: 1, schoolYear: '2024-2025', isCurrent: false, status: 'closed' }),
    ]);
    const cur = await service.getCurrentYearRepartition(new Date());
    expect(cur.success).toBe(true);
    expect(cur.data).toBeNull();
  });

  it('4. DB vide → null (création manuelle requise, aucun save)', async () => {
    mockYearRepo.find.mockResolvedValue([]);
    const cur = await service.getCurrentYearRepartition(new Date());
    expect(cur.success).toBe(true);
    expect(cur.data).toBeNull();
    expect(mockYearRepo.save).not.toHaveBeenCalled();
  });

  it('5. ensureOneCurrentAfterImport() = lecture pure sans auto-promotion (boot [3a/4])', async () => {
    mockYearRepo.find.mockResolvedValue([
      mkYear({ id: 1, schoolYear: '2023-2024', isCurrent: false, status: 'active' }),
      mkYear({
        id: 2,
        schoolYear: '2024-2025',
        isCurrent: false,
        status: 'active',
        periodConfigurations: [{ name: 'Année', start: new Date('2024-09-01'), end: new Date('2025-06-30') }],
      }),
    ]);
    // Hors plage (inter-année) → null, aucun save, aucune promotion de la plus récente.
    const cur = await service.ensureOneCurrentAfterImport(new Date('2025-08-15T12:00:00'));
    expect(cur.success).toBe(true);
    expect(cur.data).toBeNull();
    expect(mockYearRepo.save).not.toHaveBeenCalled();
    // Dans plage → couvrante, toujours sans save.
    const covering = await service.ensureOneCurrentAfterImport(new Date('2025-03-01T12:00:00'));
    expect(covering.success).toBe(true);
    expect(covering.data?.schoolYear).toBe('2024-2025');
    expect(mockYearRepo.save).not.toHaveBeenCalled();
  });
});
