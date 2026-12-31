import type { PaymentConfig } from '@/types/payment';

export interface GradeLike {
  id: string | number;
  name: string;
}

export interface ConfigLike {
  id?: unknown;
  classId: unknown;
  annualAmount?: unknown;
  inscriptionFee?: unknown;
  reInscriptionFee?: unknown;
  allowScholarship?: unknown;
  scholarshipPercentages?: unknown;
  scholarshipCriteria?: unknown;
  schoolYear?: unknown;
}

/**
 * Fusion grades × configs DB → lignes d'affichage/édition.
 *
 * CAUSE RACINE du « Classe(s) déjà configurée(s) : 1 (overwrite=false) »
 * persistant après rebuild : l'ancien mapping (dans les deux
 * PayementConfigurationView) reconstruisait `{ classId, className, montants… }`
 * en JETANT `id` et `schoolYear`. Chaque ré-enregistrement sur une classe déjà
 * configurée partait donc SANS id ni overwrite → le backend répondait
 * ALREADY_CONFIGURED, et seul le retry « Écraser » (overwrite:true) passait.
 *
 * Backend actuel : upsert systématique cléé sur la clé naturelle
 * (classId + schoolYear canonique) — plus de garde
 * `existingConfig && !isOwnTarget && !overwrite`, plus jamais
 * ALREADY_CONFIGURED. Le repli overwrite:true reste en compat
 * version-skew (vieux backend).
 *
 * On préserve désormais `id` + `schoolYear` quand la classe est configurée :
 * l'upsert backend (clé naturelle classId + schoolYear canonique) met à
 * jour en place, sans modale. Classes non configurées → `id`/`schoolYear`
 * absents (création).
 */
export function buildPaymentConfigList(
  grades: GradeLike[],
  configs: ConfigLike[],
): PaymentConfig[] {
  const list = Array.isArray(configs) ? configs : [];
  return grades.map((grade) => {
    const config = list.find((c) => String(c.classId) === String(grade.id));
    const rawId = (config as { id?: unknown } | undefined)?.id;
    const id =
      rawId != null && String(rawId).trim() !== '' && Number.isInteger(Number(rawId))
        ? Number(rawId)
        : undefined;
    const rawSy = (config as { schoolYear?: unknown } | undefined)?.schoolYear;
    const schoolYear =
      rawSy != null && String(rawSy).trim() !== '' ? String(rawSy) : undefined;
    const pct = Array.isArray((config as { scholarshipPercentages?: unknown } | undefined)?.scholarshipPercentages)
      ? ((config as { scholarshipPercentages: unknown[] }).scholarshipPercentages.map(Number) as number[])
      : [];
    return {
      classId: String(grade.id),
      className: grade.name,
      annualAmount: config ? Number((config as ConfigLike).annualAmount) || 0 : 0,
      inscriptionFee: config ? Number((config as ConfigLike).inscriptionFee) || 0 : 0,
      reInscriptionFee: config ? Number((config as ConfigLike).reInscriptionFee) || 0 : 0,
      allowScholarship: config ? Boolean((config as ConfigLike).allowScholarship) : false,
      scholarshipPercentages: config ? pct : [],
      scholarshipCriteria: config ? String((config as ConfigLike).scholarshipCriteria ?? '') : '',
      ...(id != null ? { id } : {}),
      ...(schoolYear != null ? { schoolYear } : {}),
    };
  });
}
