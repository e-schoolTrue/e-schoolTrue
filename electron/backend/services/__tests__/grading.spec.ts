import { describe, it, expect } from 'vitest'
import { baseForLevel, getAppreciation, evaluateAnnual, isPrimaryLevel } from '../../lib/grading'
import { baseForLevel as feBase, getAppreciation as feAppreciation, evaluateAnnual as feEval } from '../../../../src/utils/grade'

describe('barème guinéen primaire /10', () => {
  it('base 10 au primaire/préscolaire, 20 (ou configurée) au secondaire', () => {
    expect(baseForLevel('PRIMAIRE')).toBe(10)
    expect(baseForLevel('PRESCOLAIRE')).toBe(10)
    expect(baseForLevel('SECONDAIRE')).toBe(20)
    expect(baseForLevel('SECONDAIRE', 10)).toBe(10)
    expect(isPrimaryLevel('PRIMARY')).toBe(true)
    expect(feBase('PRIMAIRE')).toBe(10)
  })

  it('appréciations guinéennes exactes sur 10', () => {
    expect(getAppreciation(9, 10, 'PRIMAIRE')).toBe('Excellent')
    expect(getAppreciation(8, 10, 'PRIMAIRE')).toBe('Très Bien')
    expect(getAppreciation(7, 10, 'PRIMAIRE')).toBe('Bien')
    expect(getAppreciation(6, 10, 'PRIMAIRE')).toBe('Assez Bien')
    expect(getAppreciation(5, 10, 'PRIMAIRE')).toBe('Passable')
    expect(getAppreciation(4, 10, 'PRIMAIRE')).toBe('Insuffisant')
    expect(getAppreciation(3.99, 10, 'PRIMAIRE')).toBe('Travail Faible, Des Efforts à Faire !')
    expect(getAppreciation(3.99, 10, 'PRIMAIRE')).toBe(feAppreciation(3.99, 10, 'PRIMAIRE'))
  })

  it('appréciations collège conservées (Très Insuffisant < 8/20)', () => {
    expect(getAppreciation(18, 20, 'SECONDAIRE')).toBe('Excellent')
    expect(getAppreciation(9.9, 20, 'SECONDAIRE')).toBe('Insuffisant')
    expect(getAppreciation(7.9, 20, 'SECONDAIRE')).toBe('Très Insuffisant')
    expect(getAppreciation(18, 20)).toBe('Excellent')
  })

  it('seuils annuels primaire : Admis ≥ 5, TH ≥ 8, Félicitations 7–8, Encouragements 6–7, Blâme < 4', () => {
    expect(evaluateAnnual(8, 10, 'PRIMAIRE').distinctions).toEqual({ tableauHonneur: true, felicitations: false, encouragements: false })
    expect(evaluateAnnual(7.5, 10, 'PRIMAIRE').distinctions).toEqual({ tableauHonneur: false, felicitations: true, encouragements: false })
    expect(evaluateAnnual(6.5, 10, 'PRIMAIRE').distinctions).toEqual({ tableauHonneur: false, felicitations: false, encouragements: true })
    expect(evaluateAnnual(5, 10, 'PRIMAIRE').finalDecision).toBe('Admis')
    expect(evaluateAnnual(4.9, 10, 'PRIMAIRE').finalDecision).toBe('Ajourné')
    expect(evaluateAnnual(3.5, 10, 'PRIMAIRE').discipline.blameTravail).toBe(true)
    expect(evaluateAnnual(4.5, 10, 'PRIMAIRE').discipline.avertissementTravail).toBe(true)
  })

  it('seuils secondaire /20 inchangés et parité front/back', () => {
    const ev = evaluateAnnual(16, 20, 'SECONDAIRE')
    expect(ev.distinctions.tableauHonneur).toBe(true)
    expect(ev.finalDecision).toBe('Admis')
    expect(evaluateAnnual(9, 20, 'SECONDAIRE').finalDecision).toBe('Redouble')
    expect(evaluateAnnual(9, 20, 'SECONDAIRE').appreciation).toBe(feEval(9, 20, 'SECONDAIRE').appreciation)
    expect(evaluateAnnual(3.5, 10, 'PRIMAIRE').finalDecision).toBe(feEval(3.5, 10, 'PRIMAIRE').finalDecision)
  })
})
