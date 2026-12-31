import { normSlot } from '@/composables/useScheduleSlots'

export interface ScheduleLike {
  id?: number
  classId?: number
  professorId?: number
  courseId?: number
  day?: string
  timeSlot?: string
  class?: { id?: number; name?: string; level?: string; type?: string } | null
  professor?: { id?: number; firstname?: string; lastname?: string; civility?: string } | null
  course?: { id?: number; name?: string } | null
}

export interface TimetableConflict {
  type: 'professor' | 'class'
  key: string
  day: string
  slot: string
  label: string
  scheduleIds: number[]
  classNames: string[]
  courseNames: string[]
}

export function dayKey(day: unknown): string {
  return String(day ?? '').trim().toLowerCase()
}

export function slotKey(slot: unknown): string {
  return normSlot(String(slot ?? ''))
}

/** Détecte les conflits enseignant et classe (même jour + même créneau). */
export function detectScheduleConflicts(schedules: ScheduleLike[]): TimetableConflict[] {
  const byProf = new Map<string, ScheduleLike[]>()
  const byClass = new Map<string, ScheduleLike[]>()
  for (const s of schedules || []) {
    const d = dayKey(s.day)
    const t = slotKey(s.timeSlot)
    if (!d || !t) continue
    if (s.professorId != null) {
      const k = String(s.professorId) + '|' + d + '|' + t
      const arr = byProf.get(k) ?? []
      arr.push(s)
      byProf.set(k, arr)
    }
    if (s.classId != null) {
      const k = String(s.classId) + '|' + d + '|' + t
      const arr = byClass.get(k) ?? []
      arr.push(s)
      byClass.set(k, arr)
    }
  }
  const out: TimetableConflict[] = []
  const pushConflicts = (map: Map<string, ScheduleLike[]>, type: 'professor' | 'class') => {
    map.forEach((list, key) => {
      const classIds = new Set(list.map(x => x.classId))
      if (type === 'professor' && classIds.size < 2 && list.length < 2) return
      if (type === 'class' && list.length < 2) return
      const first = list[0]
      const profName = [first.professor?.firstname, first.professor?.lastname].filter(Boolean).join(' ')
      const classNames = list.map(x => x.class?.name || ('Classe ' + x.classId))
      const courseNames = list.map(x => x.course?.name || 'Matière')
      out.push({
        type,
        key: type + ':' + key,
        day: dayKey(first.day),
        slot: String(first.timeSlot || ''),
        label: type === 'professor' ? (profName || 'Enseignant') : (classNames[0] || 'Classe'),
        scheduleIds: list.map(x => Number(x.id)).filter(n => Number.isFinite(n)),
        classNames,
        courseNames,
      })
    })
  }
  pushConflicts(byProf, 'professor')
  pushConflicts(byClass, 'class')
  return out
}

export function normalizeCycle(levelOrType: unknown): 'PRESCOLAIRE' | 'PRIMAIRE' | 'SECONDAIRE' {
  const v = String(levelOrType ?? '').trim().toUpperCase()
  if (v === 'PRESCOLAIRE' || v === 'PRESCHOOL' || v === 'MATERNELLE') return 'PRESCOLAIRE'
  if (v === 'PRIMAIRE' || v === 'PRIMARY' || v === 'ELEMENTAIRE') return 'PRIMAIRE'
  return 'SECONDAIRE'
}
