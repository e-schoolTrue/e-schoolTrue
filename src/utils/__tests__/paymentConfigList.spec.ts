import { describe, it, expect } from 'vitest';
import { buildPaymentConfigList } from '../paymentConfigList';

/**
 * Régression cause racine « Classe(s) déjà configurée(s) : 1 (overwrite=false) »
 * persistant après rebuild : l'ancien mapping jetait `id`/`schoolYear`, donc
 * `payment:saveConfig` partait sans id → ALREADY_CONFIGURED sur classe existante.
 */
describe('buildPaymentConfigList (id/schoolYear préservés)', () => {
  const grades = [
    { id: '1', name: 'CP' },
    { id: '2', name: 'CE1' },
  ];

  it('préserve id + schoolYear de la ligne DB (édition en place, jamais ALREADY_CONFIGURED sur soi-même)', () => {
    const rows = buildPaymentConfigList(grades, [
      { id: 10, classId: '1', annualAmount: 500000, inscriptionFee: 25000, reInscriptionFee: 20000, allowScholarship: true, scholarshipPercentages: [10], scholarshipCriteria: 'x', schoolYear: '2026-2027' },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: 10, classId: '1', className: 'CP', schoolYear: '2026-2027', annualAmount: 500000 });
    expect(rows[0].scholarshipPercentages).toEqual([10]);
    // Classe non configurée → ni id ni schoolYear (création, pas d'édition).
    expect(rows[1]).toMatchObject({ classId: '2', annualAmount: 0 });
    expect(rows[1].id).toBeUndefined();
    expect(rows[1].schoolYear).toBeUndefined();
  });

  it('payload de ré-enregistrement issu du mapping contient id + schoolYear (contrat isOwnTarget backend)', () => {
    const rows = buildPaymentConfigList(grades, [
      { id: 10, classId: '1', annualAmount: 1, schoolYear: '2026-2027' },
    ]);
    const payload = {
      classId: String(rows[0].classId),
      annualAmount: Number(rows[0].annualAmount),
      ...((rows[0] as { id?: unknown }).id != null ? { id: rows[0].id as number } : {}),
      schoolYear: rows[0].schoolYear,
    };
    expect(payload.id).toBe(10);
    expect(payload.schoolYear).toBe('2026-2027');
  });

  it('id non-entier / schoolYear vide → absents (jamais de faux isOwnTarget)', () => {
    const rows = buildPaymentConfigList(grades, [
      { id: 'abc', classId: '1', annualAmount: 1, schoolYear: '  ' },
    ]);
    expect(rows[0].id).toBeUndefined();
    expect(rows[0].schoolYear).toBeUndefined();
  });

  it('liste vide / configs absentes → lignes zéro sans id', () => {
    const rows = buildPaymentConfigList(grades, []);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.id === undefined && r.annualAmount === 0)).toBe(true);
  });
});
