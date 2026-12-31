export type NormalizedLevel = 'PRESCOLAIRE' | 'PRIMAIRE' | 'SECONDAIRE' | null

export function normalizeGradeLevel(level?: unknown): NormalizedLevel {
  if (level == null) return null
  const v = String(level).trim().toUpperCase()
  if (!v) return null
  if (v === 'PRESCHOOL' || v === 'PRESCOLAIRE' || v === 'MATERNELLE') return 'PRESCOLAIRE'
  if (v === 'PRIMARY' || v === 'PRIMAIRE' || v === 'ELEMENTAIRE') return 'PRIMAIRE'
  if (v === 'SECONDARY' || v === 'SECONDAIRE' || v === 'COLLEGE' || v === 'LYCEE') return 'SECONDAIRE'
  return null
}

export function isPrimaryLevel(level?: unknown): boolean {
  const lv = normalizeGradeLevel(level)
  return lv === 'PRIMAIRE' || lv === 'PRESCOLAIRE'
}

/** Base de notation : /10 au primaire/préscolaire, base configurée (défaut 20) au secondaire. */
export function baseForLevel(level?: unknown, configuredBase?: number | null): number {
  if (isPrimaryLevel(level)) return 10
  const b = Number(configuredBase)
  return Number.isFinite(b) && b > 0 ? b : 20
}

/** Appréciations : barème guinéen au primaire, barème historique au secondaire. */
export function getAppreciation(note: number, base = 20, level?: unknown): string {
  const n = Number(note)
  const b = Number(base)
  if (!Number.isFinite(n) || !Number.isFinite(b) || b <= 0) return 'Travail Faible, Des Efforts à Faire !'
  const primary = isPrimaryLevel(level)
  if (n >= 0.9 * b) return 'Excellent'
  if (n >= 0.8 * b) return 'Très Bien'
  if (n >= 0.7 * b) return 'Bien'
  if (n >= 0.6 * b) return 'Assez Bien'
  if (n >= 0.5 * b) return 'Passable'
  if (n >= 0.4 * b) return 'Insuffisant'
  return primary ? 'Travail Faible, Des Efforts à Faire !' : 'Très Insuffisant'
}

export interface AnnualDecisionState {
  honors: boolean
  admitted: boolean
  session: boolean
  repeat: boolean
  excluded: boolean
}

export interface AnnualEvaluation {
  distinctions: { tableauHonneur: boolean; encouragements: boolean; felicitations: boolean }
  discipline: {
    avertissementTravail: boolean
    blameTravail: boolean
    avertissementConduite: boolean
    blameConduite: boolean
    exclusionTemporaire: boolean
  }
  finalDecision: string
  appreciation: string
  decisions: AnnualDecisionState
}

/**
 * Seuils annuels proportionnels à la base :
 * primaire /10 : Admis ≥ 5, TH ≥ 8, Félicitations 7–8, Encouragements 6–7,
 * Avertissement travail 4–5, Blâme < 4 ; secondaire /20 : mêmes ratios
 * (Admis ≥ 10, TH ≥ 16, Félicitations 14–16, Encouragements 12–14, etc.).
 */
export function evaluateAnnual(average: number, base = 20, level?: unknown): AnnualEvaluation {
  const avg = Number(average) || 0
  const b = Number(base) > 0 ? Number(base) : 20
  const ratio = avg / b
  const primary = isPrimaryLevel(level)
  const admitted = ratio >= 0.5
  return {
    distinctions: {
      tableauHonneur: ratio >= 0.8,
      felicitations: ratio >= 0.7 && ratio < 0.8,
      encouragements: ratio >= 0.6 && ratio < 0.7,
    },
    discipline: {
      avertissementTravail: ratio >= 0.4 && ratio < 0.5,
      blameTravail: ratio < 0.4,
      avertissementConduite: false,
      blameConduite: false,
      exclusionTemporaire: false,
    },
    finalDecision: admitted ? 'Admis' : (primary ? 'Ajourné' : 'Redouble'),
    appreciation: getAppreciation(avg, b, level),
    decisions: {
      honors: ratio >= 0.8,
      admitted,
      session: ratio >= 0.4 && ratio < 0.5,
      repeat: !admitted && ratio >= 0.4,
      excluded: false,
    },
  }
}

export function formatNumber(num: number | null | undefined): string {
  if (num == null || isNaN(num)) return '0.00'
  return num.toFixed(2)
}
