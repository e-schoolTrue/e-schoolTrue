export interface PeriodConfiguration {
    start: string | Date;
    end: string | Date;
    name: string;
}

export type YearStatus = "active" | "closed";

/** Niveau scolaire 3-voies (`null` = année unique legacy, sans ventilation). */
export type SchoolLevel = 'PRESCOLAIRE' | 'PRIMAIRE' | 'SECONDAIRE';

export interface YearRepartition {
    id?: number;
    schoolYear: string;
    /** Niveau 3-voies. Absent/`null` = année unique legacy (non ventilée). */
    level?: SchoolLevel | null;
    periodConfigurations: PeriodConfiguration[];
    created_at?: Date;
    updated_at?: Date;
    isCurrent?: boolean;
    /** Statut du plan V3 : `active` (écriture) ou `closed` (lecture seule). Absent = `active` (compat backend). */
    status?: YearStatus;
    closedAt?: string | Date | null;
}

export interface YearRepartitionCreateInput {
    schoolYear: string;
    /** Niveau 3-voies (forward-compatible : ignoré par les backends legacy). */
    level?: SchoolLevel | null;
    periodConfigurations: PeriodConfiguration[];
}

export interface YearRepartitionUpdateInput {
    schoolYear?: string;
    /** Niveau 3-voies (forward-compatible : ignoré par les backends legacy). */
    level?: SchoolLevel | null;
    periodConfigurations?: PeriodConfiguration[];
}

export interface YearRepartitionResponse {
    id: number;
    schoolYear: string;
    /** Niveau 3-voies. Absent/`null` = année unique legacy (non ventilée). */
    level?: SchoolLevel | null;
    periodConfigurations: PeriodConfiguration[];
    isCurrent: boolean;
    status?: YearStatus;
    closedAt?: string | null;
    created_at: string;
    updated_at: string;
}

/** Payload de bascule d'année — `year:switch` validé serveur, fallback `yearRepartition:setCurrent`. */
export interface YearSwitchInput {
    yearId: number;
}

/** Options de clonage `year:clone` (créer N à partir de N-1). */
export interface YearCloneOptions {
    copyPayment: boolean;
    copyTranches: boolean;
    copyGrading: boolean;
    copyFeeItems: boolean;
}

export interface YearCloneInput extends YearCloneOptions {
    sourceId: number;
}

export interface YearClonePreview {
    paymentConfigs: number;
    tranches: number;
    gradingConfigs: number;
    feeItems: number;
}

/** Erreur métier retournée quand une écriture vise une année clôturée. */
export const YEAR_CLOSED_CODE = 'YEAR_CLOSED';
/** Refus d'activation hors plage : today ∉ [start,end] (règle date). */
export const YEAR_OUT_OF_RANGE_CODE = 'YEAR_OUT_OF_RANGE';

/* ------------------------------------------------------------------ */
/* Contrat validé — suppression année = purge totale (frontend)        */
/*                                                                     */
/* - Purge totale : configs + données d'origine (paiements, absences,  */
/*   notes, élèves d'origine, affectations profs), sauf `staged`       */
/*   rattachés à l'origine (O) qui restent affichés en réinscription.  */
/* - Bourses : cascade AUTO (plus de refus `SCHOLARSHIPS_EXIST`) —     */
/*   bourses liées + paiements liés purgés d'office                    */
/*   (`onScholarships: 'cascade'` toujours envoyé). Vieux backend       */
/*   retournant encore `SCHOLARSHIPS_EXIST` → repli d'affichage         */
/*   d'erreur claire côté UI (sans blocage opt-in).                    */
/* - Annuaire profs jamais supprimé par défaut (`confirmAnnuaire`).    */
/* - Backend : `yearRepartition:preview-delete` (aperçu + guards) puis  */
/*   `yearRepartition:delete` avec `{ id, confirmYear, counts,         */
/*   onScholarships?, confirmAnnuaire?, backupId? }`. Frontend tolérant */
/*   : backend legacy sans preview → mode dégradé (bare `id`).         */
/* ------------------------------------------------------------------ */

/** Guards affichés par la modale de suppression enrichie. */
export type YearDeleteGuardCode =
  | 'YEAR_CLOSED'
  | 'SCHOLARSHIPS_EXIST'
  | 'ORPHAN_YEAR'
  | 'BACKUP_REQUIRED'
  | 'CONFIRMATION_REQUIRED';

export interface YearDeleteGuard {
  code: YearDeleteGuardCode;
  /** Message backend (ou fallback frontend) à afficher tel quel. */
  message?: string;
  /** SCHOLARSHIPS_EXIST : nombre de bourses liées. */
  count?: number;
  /** ORPHAN_YEAR : libellé d'année d'accueil suggérée (ex. `2026-2027`). */
  suggestedYear?: string;
}

/** Compteurs du contrat `preview-delete` (X / Y / Z / W). */
export interface YearDeletePreviewCounts {
  /** X — total configs clonées purgées (+ détail par table). */
  configs: number;
  configsDetail?: Record<string, number>;
  /** Y — données d'origine purgées (paiements / absences / notes). */
  payments: number;
  absences: number;
  grades: number;
  /** Z — élèves d'origine supprimés (+ matricules pour l'audit). */
  originStudents: number;
  originMatricules: string[];
  /** W — reconduits rattachés à l'origine O (conservés, affichés en réinscription). */
  reattachedToOrigin: number;
  /** Libellé d'origine O (ex. `2025-2026`). */
  originYear?: string;
  /** Affectations profs purgées (annuaire conservé). */
  profAssignmentsPurged: number;
  /** Annuaire profs conservé par défaut (toujours vrai sauf opt-in strict). */
  directoryKept: boolean;
}

/** Aperçu normalisé côté frontend (tolérant aux formes backend). */
export interface YearDeletePreview {
  schoolYear: string;
  level?: SchoolLevel | null;
  counts: YearDeletePreviewCounts;
  guards: YearDeleteGuard[];
  /** SCHOLARSHIPS_EXIST : détail bourses (n + items éventuels). */
  scholarships?: { count: number; items?: Array<{ id?: number; label?: string }> };
  /** BACKUP_REQUIRED : backup frais recommandé (avertissement non bloquant, double confirmation suffit). */
  backupRequired: boolean;
  /** ORPHAN_YEAR : année d'accueil suggérée si aucun successeur. */
  orphanSuggestion?: string | null;
  /** Message backend brut (bilan) conservé pour affichage. */
  rawMessage?: string;
}

/** Payload du contrat `yearRepartition:delete` (nouveau backend). */
export interface YearDeleteInput {
  id: number;
  /** Saisie de confirmation, ex. `SUPPRIMER 2026-2027`. */
  confirmYear: string;
  counts?: YearDeletePreviewCounts;
  /** Bourses : cascade auto (`'cascade'` toujours envoyé). `'reject'` conservé
   *  pour compat vieux backend uniquement (jamais envoyé par l'UI). */
  onScholarships?: 'reject' | 'cascade';
  /** Supprimer l'annuaire d'origine strict (opt-in, jamais par défaut). */
  confirmAnnuaire?: boolean;
  /** Id du backup frais vérifié (optionnel, non bloquant même si guard BACKUP_REQUIRED). */
  backupId?: string;
}

/** Libellé de confirmation attendu, ex. `SUPPRIMER 2026-2027`. */
export const yearDeleteConfirmLabel = (schoolYear: string): string =>
  `SUPPRIMER ${(schoolYear || '').trim()}`;
