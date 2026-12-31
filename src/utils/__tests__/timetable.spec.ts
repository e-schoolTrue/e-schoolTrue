import { describe, it, expect } from 'vitest'
import { detectScheduleConflicts, normalizeCycle, dayKey, slotKey } from '../timetable'

describe('timetable conflicts', () => {
  const s = (o: any) => ({ id: 1, day: 'lundi', timeSlot: '10:00-11:00', ...o })

  it('normalise jour/créneau', () => {
    expect(dayKey(' Lundi ')).toBe('lundi')
    expect(slotKey('10h-11h')).toBe('10:00-11:00')
    expect(slotKey('10:00-11:00')).toBe('10:00-11:00')
  })

  it('détecte un conflit enseignant (même prof sur 2 classes au même créneau)', () => {
    const list = [
      s({ id: 1, professorId: 7, classId: 1, class: { name: '3ème A' }, professor: { firstname: 'Mme', lastname: 'Camara' } }),
      s({ id: 2, professorId: 7, classId: 2, class: { name: '5ème A' }, professor: { firstname: 'Mme', lastname: 'Camara' } }),
    ]
    const c = detectScheduleConflicts(list)
    expect(c).toHaveLength(1)
    expect(c[0].type).toBe('professor')
    expect(c[0].label).toBe('Mme Camara')
    expect(c[0].scheduleIds).toEqual([1, 2])
  })

  it('détecte un conflit classe (2 cours pour la même classe au même créneau)', () => {
    const list = [
      s({ id: 1, professorId: 7, classId: 1, class: { name: '3ème A' } }),
      s({ id: 2, professorId: 8, classId: 1, class: { name: '3ème A' } }),
    ]
    const c = detectScheduleConflicts(list)
    expect(c.some(x => x.type === 'class')).toBe(true)
  })

  it('aucun conflit si créneaux différents ou jours différents', () => {
    const list = [
      s({ id: 1, professorId: 7, classId: 1 }),
      s({ id: 2, professorId: 7, classId: 2, timeSlot: '11:00-12:00' }),
      s({ id: 3, professorId: 7, classId: 3, day: 'mardi' }),
    ]
    expect(detectScheduleConflicts(list)).toHaveLength(0)
  })

  it('normalise les cycles', () => {
    expect(normalizeCycle('PRIMARY')).toBe('PRIMAIRE')
    expect(normalizeCycle('PRESCOLAIRE')).toBe('PRESCOLAIRE')
    expect(normalizeCycle('SECONDARY')).toBe('SECONDAIRE')
    expect(normalizeCycle(null)).toBe('SECONDAIRE')
  })
})
