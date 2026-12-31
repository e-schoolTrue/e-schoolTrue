<template>
  <div class="timetable-general">
    <el-card shadow="never" class="header-card">
      <div class="page-head">
        <div class="title-block">
          <el-icon :size="30" color="#2563eb"><Calendar /></el-icon>
          <div>
            <h1>Emploi du temps général — Toute l'école</h1>
            <p>{{ schoolInfo?.name || 'Établissement' }} · {{ schoolYearLabel || 'Année scolaire' }} · Vue consolidée</p>
          </div>
        </div>
        <div class="actions">
          <el-select v-model="filters.format" size="small" style="width: 110px">
            <el-option label="A4 paysage" value="A4" />
            <el-option label="A3 paysage" value="A3" />
          </el-select>
          <el-button type="primary" :icon="Printer" @click="printTimetable">Imprimer / PDF</el-button>
          <el-button type="success" :icon="Download" @click="exportExcel">Exporter Excel</el-button>
        </div>
      </div>
    </el-card>

    <el-card shadow="never" class="filters-card">
      <div class="filters">
        <el-select v-model="filters.cycle" placeholder="Cycle" clearable style="width: 150px">
          <el-option label="Tous les cycles" value="" />
          <el-option label="Préscolaire" value="PRESCOLAIRE" />
          <el-option label="Primaire" value="PRIMAIRE" />
          <el-option label="Secondaire" value="SECONDAIRE" />
        </el-select>
        <el-select v-model="filters.classIds" multiple collapse-tags placeholder="Classes (toutes par défaut)" clearable style="width: 260px">
          <el-option v-for="c in classes" :key="c.id" :label="c.name" :value="c.id" />
        </el-select>
        <el-select v-model="filters.teacherId" placeholder="Enseignant" clearable style="width: 200px">
          <el-option v-for="t in teachers" :key="t.id" :label="t.name" :value="t.id" />
        </el-select>
        <div class="day-pills">
          <el-button
            v-for="d in days"
            :key="d.key"
            size="small"
            :type="filters.day === d.key ? 'primary' : 'default'"
            @click="filters.day = d.key"
          >{{ d.label }}</el-button>
          <el-button size="small" :type="filters.day === 'all' ? 'primary' : 'default'" @click="filters.day = 'all'">Semaine</el-button>
        </div>
      </div>
    </el-card>

    <div class="kpis">
      <div class="kpi"><span>Classes</span><strong>{{ visibleClasses.length }}</strong></div>
      <div class="kpi"><span>Enseignants</span><strong>{{ visibleTeachersCount }}</strong></div>
      <div class="kpi green"><span>Créneaux planifiés</span><strong>{{ visibleScheduleCount }}</strong></div>
      <div class="kpi red"><span>Conflits détectés</span><strong>{{ visibleConflicts.length }}</strong></div>
      <div class="kpi"><span>Créneaux libres</span><strong>{{ freeCellsCount }}</strong></div>
    </div>

    <el-alert v-if="visibleConflicts.length > 0" type="error" :closable="false" show-icon class="conflict-alert">
      <template #title>
        <strong>{{ visibleConflicts.length }} conflit(s) détecté(s)</strong>
      </template>
      <div v-for="c in visibleConflicts" :key="c.key" class="conflict-line">
        {{ c.type === 'professor' ? 'Enseignant' : 'Classe' }} — {{ c.label }} : {{ dayLabel(c.day) }} {{ c.slot }}
        ({{ c.classNames.join(' / ') }})
      </div>
    </el-alert>

    <el-card v-if="loading" shadow="never"><el-skeleton :rows="6" animated /></el-card>
    <el-card v-else-if="visibleClasses.length === 0" shadow="never">
      <el-empty description="Aucune classe à afficher" />
    </el-card>
    <template v-else>
      <el-card v-for="d in visibleDays" :key="d.key" shadow="never" class="day-card">
        <template #header>
          <div class="day-head">
            <strong>{{ d.label }}</strong>
            <span>{{ visibleClasses.length }} classe(s) · {{ timeSlots.length }} créneau(x)</span>
          </div>
        </template>
        <div class="grid-scroll">
          <table class="tt-table">
            <thead>
              <tr>
                <th rowspan="2" class="time-col">Horaires</th>
                <th v-for="g in groupedClasses" :key="g.cycle" :colspan="g.classes.length" class="cycle-head" :class="'cycle-' + g.cycle.toLowerCase()">{{ g.label }}</th>
              </tr>
              <tr>
                <th v-for="c in visibleClasses" :key="c.id">{{ c.name }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="slot in timeSlots" :key="slot.key">
                <td class="time-cell">{{ slot.label }}</td>
                <td v-for="c in visibleClasses" :key="c.id" class="tt-cell" @click="openCell(d.key, slot, c.id)">
                  <template v-if="cellItems(c.id, d.key, slot.key).length > 0">
                    <div
                      v-for="item in cellItems(c.id, d.key, slot.key)"
                      :key="item.id"
                      class="cell-item"
                      :class="{ conflict: conflictIds.has(Number(item.id)) }"
                      :style="{ borderLeftColor: courseColor(item.course?.name), background: courseBg(item.course?.name) }"
                    >
                      <span class="course">{{ item.course?.name || 'Matière' }}</span>
                      <span class="prof">{{ profName(item.professor) }}</span>
                    </div>
                  </template>
                  <span v-else class="free">Libre</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </el-card>
    </template>

    <el-dialog v-model="detailOpen" title="Détail du créneau" width="520px">
      <div v-if="detail">
        <p><strong>{{ dayLabel(detail.day) }} · {{ detail.slot.label }}</strong> — {{ detail.className }}</p>
        <div v-for="item in detail.items" :key="item.id" class="detail-item">
          <div><strong>{{ item.course?.name || 'Matière' }}</strong> — {{ profName(item.professor) }}</div>
          <el-button size="small" text type="primary" @click="openClassTimetable(detail.classId)">Ouvrir l'emploi du temps de la classe</el-button>
          <el-button v-if="item.professorId" size="small" text type="primary" @click="openProfessorTimetable()">Voir l'emploi du temps du professeur</el-button>
        </div>
      </div>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Calendar, Printer, Download } from '@element-plus/icons-vue'
import * as XLSX from 'xlsx'
import { generateSlots, normSlot } from '@/composables/useScheduleSlots'
import { dayKey, slotKey, detectScheduleConflicts, normalizeCycle } from '@/utils/timetable'
import { renderSharedDocumentHeaderHtml, getPrintAutoFitTag, getCountryHeaderData } from '@/utils/printHeader'
import { useYearStore } from '@/stores/yearStore'

const router = useRouter()
const days = [
  { key: 'lundi', label: 'Lundi' },
  { key: 'mardi', label: 'Mardi' },
  { key: 'mercredi', label: 'Mercredi' },
  { key: 'jeudi', label: 'Jeudi' },
  { key: 'vendredi', label: 'Vendredi' },
  { key: 'samedi', label: 'Samedi' },
]
const filters = reactive({
  cycle: '',
  classIds: [] as number[],
  teacherId: null as number | null,
  day: 'lundi',
  format: 'A4',
})
const classes = ref<any[]>([])
const schedules = ref<any[]>([])
const schoolInfo = ref<any>(null)
const loading = ref(false)
const timeSlots = ref<{ key: string; label: string }[]>([])
const detailOpen = ref(false)
const detail = ref<any>(null)

function scopedYear(): string | undefined {
  try { return useYearStore().currentSchoolYear || undefined } catch { return undefined }
}
const schoolYearLabel = computed(() => scopedYear() || schoolInfo.value?.schoolYear || '')

const teachers = computed(() => {
  const map = new Map<number, string>()
  for (const s of schedules.value) {
    if (s.professorId != null && !map.has(Number(s.professorId))) {
      map.set(Number(s.professorId), profName(s.professor) || ('Enseignant ' + s.professorId))
    }
  }
  return Array.from(map.entries()).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
})

function className(cls: any): string { return String(cls?.name || 'Classe') }
function classCycle(cls: any): string { return normalizeCycle(cls?.level ?? cls?.type) }

const visibleClasses = computed(() => {
  return classes.value.filter((c) => {
    if (filters.cycle && classCycle(c) !== filters.cycle) return false
    if (filters.classIds.length > 0 && !filters.classIds.includes(Number(c.id))) return false
    return true
  })
})

const groupedClasses = computed(() => {
  const order = ['PRESCOLAIRE', 'PRIMAIRE', 'SECONDAIRE']
  const labels: Record<string, string> = { PRESCOLAIRE: 'Préscolaire', PRIMAIRE: 'Primaire', SECONDAIRE: 'Secondaire' }
  return order
    .map((cy) => ({ cycle: cy, label: labels[cy], classes: visibleClasses.value.filter(c => classCycle(c) === cy) }))
    .filter(g => g.classes.length > 0)
})

const visibleDays = computed(() => filters.day === 'all' ? days : days.filter(d => d.key === filters.day))
const visibleDayKeys = computed(() => new Set(visibleDays.value.map(d => d.key)))

const visibleSchedules = computed(() => {
  const clsIds = new Set(visibleClasses.value.map(c => Number(c.id)))
  return schedules.value.filter((s) => {
    if (!clsIds.has(Number(s.classId))) return false
    if (filters.teacherId != null && Number(s.professorId) !== Number(filters.teacherId)) return false
    if (!visibleDayKeys.value.has(dayKey(s.day))) return false
    return true
  })
})

const visibleScheduleCount = computed(() => visibleSchedules.value.length)
const visibleTeachersCount = computed(() => new Set(visibleSchedules.value.map(s => Number(s.professorId))).size)

const allConflicts = computed(() => detectScheduleConflicts(schedules.value))
const visibleConflicts = computed(() => {
  const clsIds = new Set(visibleClasses.value.map(c => Number(c.id)))
  return allConflicts.value.filter((c) => {
    const inDay = visibleDayKeys.value.has(c.day)
    const inClass = clsIds.size > 0
    return inDay && inClass && (filters.teacherId == null || c.type === 'class' || c.scheduleIds.some(id => schedules.value.some(s => Number(s.id) === id && Number(s.professorId) === Number(filters.teacherId))))
  })
})
const conflictIds = computed(() => {
  const ids = new Set<number>()
  for (const c of visibleConflicts.value) c.scheduleIds.forEach(id => ids.add(id))
  return ids
})

const freeCellsCount = computed(() => {
  return visibleDays.value.length * timeSlots.value.length * visibleClasses.value.length - visibleScheduleCount.value
})

function parseStart(slot: string): number {
  const first = String(slot || '').split('-')[0] || ''
  const m = /^(\d{1,2})(?::|h)(\d{0,2})/.exec(first.replace(/\s/g, ''))
  if (!m) return 0
  return Number(m[1]) * 60 + Number(m[2] || 0)
}

function buildSlotsFromConfig(cfg: any) {
  const merged = {
    startHour: cfg?.startHour ?? 8,
    startMinutes: cfg?.startMinutes ?? 0,
    endHour: cfg?.endHour ?? 18,
    endMinutes: cfg?.endMinutes ?? 0,
    slotDuration: cfg?.slotDuration ?? 60,
    lunchStart: cfg?.lunchStart ?? 12,
    lunchStartMinutes: cfg?.lunchStartMinutes ?? 0,
    lunchEnd: cfg?.lunchEnd ?? 14,
    lunchEndMinutes: cfg?.lunchEndMinutes ?? 0,
  }
  const generated = generateSlots(merged).map(s => ({ key: normSlot(s.key), label: s.label }))
  const seen = new Set(generated.map(s => s.key))
  for (const sch of schedules.value) {
    const k = slotKey(sch.timeSlot)
    if (k && !seen.has(k)) {
      seen.add(k)
      generated.push({ key: k, label: String(sch.timeSlot || k).replace(':', 'h') })
    }
  }
  generated.sort((a, b) => parseStart(a.key) - parseStart(b.key))
  timeSlots.value = generated
}

async function loadData() {
  loading.value = true
  try {
    const sy = scopedYear()
    const [schoolRes, classesRes, schedulesRes] = await Promise.all([
      window.ipcRenderer.invoke('school:get').catch(() => null),
      window.ipcRenderer.invoke('grade:all').catch(() => null),
      window.ipcRenderer.invoke('schedule:all', sy ? { schoolYear: sy } : undefined).catch(() => null),
    ])
    if (schoolRes?.success && schoolRes.data) schoolInfo.value = schoolRes.data
    const clsData = classesRes?.data ?? classesRes ?? []
    classes.value = Array.isArray(clsData) ? clsData : []
    const schData = schedulesRes?.data ?? []
    schedules.value = Array.isArray(schData) ? schData : []
    let cfg: any = null
    for (const cls of classes.value.slice(0, 5)) {
      try {
        const res = await window.ipcRenderer.invoke('schedule-config:get', { classId: cls.id })
        if (res?.success && res.data) { cfg = res.data; break }
      } catch { /* config globale */ }
    }
    buildSlotsFromConfig(cfg)
  } catch (e) {
    console.error('Erreur chargement emploi du temps général:', e)
    ElMessage.error('Erreur lors du chargement de l\'emploi du temps général')
  } finally {
    loading.value = false
  }
}

function cellItems(classId: number, day: string, slot: string) {
  return visibleSchedules.value.filter((s) => Number(s.classId) === Number(classId) && dayKey(s.day) === day && slotKey(s.timeSlot) === slot)
}
function profName(p: any): string {
  return [p?.firstname, p?.lastname].filter(Boolean).join(' ')
}
function dayLabel(key: string): string {
  return days.find(d => d.key === key)?.label || key
}
function courseColor(name: string | undefined): string {
  const pal = ['#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#475569']
  const s = String(name || '')
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return pal[h % pal.length]
}
function courseBg(name: string | undefined): string {
  const c = courseColor(name)
  return c + '14'
}

function openCell(day: string, slot: { key: string; label: string }, classId: number) {
  const items = cellItems(classId, day, slot.key)
  if (items.length === 0) return
  const cls = classes.value.find(c => Number(c.id) === Number(classId))
  detail.value = { day, slot, classId, className: className(cls), items }
  detailOpen.value = true
}
function openClassTimetable(classId: number) {
  detailOpen.value = false
  router.push({ path: '/planning/students/planning', query: { classId: String(classId) } })
}
function openProfessorTimetable() {
  detailOpen.value = false
  router.push('/planning/professors/planning')
}

function esc(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function buildPrintHtml(): string {
  const school = schoolInfo.value || {}
  const cData = getCountryHeaderData(school.country, school.town, school)
  const clsCols = visibleClasses.value
  let pages = ''
  for (const d of visibleDays.value) {
    let rows = ''
    for (const slot of timeSlots.value) {
      rows += '<tr><td class="time">' + esc(slot.label) + '</td>'
      for (const c of clsCols) {
        const items = cellItems(Number(c.id), d.key, slot.key)
        if (items.length === 0) {
          rows += '<td class="free">—</td>'
        } else {
          const cell = items.map((it) => {
            const conf = conflictIds.value.has(Number(it.id)) ? ' conf' : ''
            return '<div class="it' + conf + '"><strong>' + esc(it.course?.name || 'Matière') + '</strong><small>' + esc(profName(it.professor)) + '</small></div>'
          }).join('')
          rows += '<td>' + cell + '</td>'
        }
      }
      rows += '</tr>'
    }
    const header = renderSharedDocumentHeaderHtml({
      school,
      logoUrl: school?.logo?.url || '',
      title: 'Emploi du temps général — ' + d.label,
      subtitle: (schoolYearLabel.value || '') + ' · ' + clsCols.length + ' classe(s)',
    })
    pages += '<div class="tt-page" data-autofit="1">' + header
    pages += '<table class="tt-print"><thead><tr><th style="width:70px;">Horaire</th>'
    for (const c of clsCols) pages += '<th>' + esc(className(c)) + '</th>'
    pages += '</tr></thead><tbody>' + rows + '</tbody></table>'
    pages += '<div class="tt-foot"><span>' + esc(school.name || '') + ' — Emploi du temps général généré par e-school</span><span>' + esc(cData.countryName) + ' · ' + esc(d.label) + '</span></div></div>'
  }
  const pageSize = filters.format === 'A3' ? 'A3 landscape' : 'A4 landscape'
  return '<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Emploi du temps général</title><style>' +
    '@page{size:' + pageSize + ';margin:8mm;}body{font-family:Inter,Arial,sans-serif;margin:0;padding:10px;background:#f1f5f9;}' +
    '.tt-page{background:#fff;padding:10px 12px;margin-bottom:12px;page-break-after:always;box-sizing:border-box;}' +
    '.tt-page:last-child{page-break-after:auto;}' +
    '.tt-print{width:100%;border-collapse:collapse;table-layout:fixed;margin-top:6px;}' +
    '.tt-print th{background:#1e3a8a;color:#fff;font-size:7.5px;padding:3px 2px;border:1px solid #1e3a8a;text-align:center;}' +
    '.tt-print td{border:1px solid #cbd5e1;font-size:7px;padding:2px;vertical-align:middle;text-align:center;height:28px;overflow-wrap:anywhere;}' +
    '.tt-print td.time{background:#f1f5f9;font-weight:700;}' +
    '.tt-print td.free{color:#94a3b8;}' +
    '.tt-print .it strong{display:block;font-size:7px;line-height:1.15;}.tt-print .it small{display:block;font-size:6px;color:#475569;}' +
    '.tt-print .conf{background:#fee2e2;color:#b91c1c;}' +
    '.tt-foot{display:flex;justify-content:space-between;font-size:6.5px;color:#475569;margin-top:5px;}' +
    '@media print{body{background:#fff;padding:0;}.tt-page{margin:0;padding:0;}}' +
    '</style></head><body>' + pages + getPrintAutoFitTag() + '</body></html>'
}

function printTimetable() {
  if (visibleClasses.value.length === 0) { ElMessage.warning('Aucune classe à imprimer'); return }
  const html = buildPrintHtml()
  const w = window.open('', '_blank', 'width=1200,height=850,scrollbars=yes,resizable=yes')
  if (!w) { ElMessage.error('Popup bloquée. Autorisez les popups pour imprimer.'); return }
  w.document.write(html)
  w.document.close()
  w.onload = () => { setTimeout(() => { w.focus(); w.print() }, 300) }
  setTimeout(() => { if (w && !w.closed) { w.focus(); w.print() } }, 900)
}

function exportExcel() {
  if (visibleClasses.value.length === 0) { ElMessage.warning('Aucune donnée à exporter'); return }
  const wb = XLSX.utils.book_new()
  for (const d of visibleDays.value) {
    const aoa: any[][] = []
    aoa.push(['Emploi du temps général — ' + d.label])
    aoa.push([schoolInfo.value?.name || '', schoolYearLabel.value || ''])
    aoa.push(['Horaire', ...visibleClasses.value.map(c => className(c))])
    for (const slot of timeSlots.value) {
      const row: any[] = [slot.label]
      for (const c of visibleClasses.value) {
        const items = cellItems(Number(c.id), d.key, slot.key)
        row.push(items.length === 0 ? '' : items.map(it => (it.course?.name || 'Matière') + ' — ' + profName(it.professor)).join(' / '))
      }
      aoa.push(row)
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa)
    XLSX.utils.book_append_sheet(wb, ws, d.label)
  }
  XLSX.writeFile(wb, 'Emploi_du_temps_general_' + (schoolYearLabel.value || 'ecole') + '.xlsx')
}

onMounted(loadData)
</script>

<style scoped>
.timetable-general { padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.page-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.title-block { display: flex; align-items: center; gap: 10px; }
.title-block h1 { margin: 0; font-size: 18px; }
.title-block p { margin: 2px 0 0; color: #64748b; font-size: 12px; }
.actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.filters { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.day-pills { display: flex; gap: 4px; flex-wrap: wrap; }
.kpis { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; }
.kpi { background: #fff; border-left: 3px solid #2563eb; border-radius: 8px; padding: 9px 11px; box-shadow: 0 1px 4px rgba(15,23,42,.08); }
.kpi span { display: block; font-size: 10px; text-transform: uppercase; color: #64748b; letter-spacing: .04em; }
.kpi strong { font-size: 20px; }
.kpi.green { border-left-color: #16a34a; }
.kpi.red { border-left-color: #dc2626; background: #fff7f7; }
.conflict-line { font-size: 12px; margin-top: 3px; }
.day-card :deep(.el-card__body) { padding: 10px; }
.day-head { display: flex; justify-content: space-between; align-items: center; font-size: 13px; }
.day-head span { color: #64748b; font-size: 11px; }
.grid-scroll { overflow-x: auto; }
.tt-table { width: 100%; border-collapse: collapse; table-layout: fixed; min-width: 760px; }
.tt-table th { background: #f8fafc; border: 1px solid #e2e8f0; padding: 5px 4px; font-size: 11px; color: #334155; }
.tt-table th.time-col { width: 84px; }
.tt-table th.cycle-head { font-size: 10px; text-transform: uppercase; letter-spacing: .04em; }
.tt-table th.cycle-prescolaire { background: #dcfce7; color: #166534; }
.tt-table th.cycle-primaire { background: #dbeafe; color: #1d4ed8; }
.tt-table th.cycle-secondaire { background: #ede9fe; color: #6d28d9; }
.tt-table td { border: 1px solid #e2e8f0; padding: 3px; height: 54px; vertical-align: top; }
.tt-table td.time-cell { background: #f8fafc; font-size: 11px; font-weight: 700; color: #475569; vertical-align: middle; text-align: center; width: 84px; }
.tt-cell { cursor: pointer; }
.tt-cell:hover { background: #f8fafc; }
.cell-item { border-left: 4px solid #2563eb; border-radius: 5px; padding: 3px 5px; margin-bottom: 2px; display: flex; flex-direction: column; gap: 1px; }
.cell-item.conflict { outline: 2px solid #dc2626; background: #fef2f2 !important; }
.cell-item .course { font-size: 10.5px; font-weight: 700; color: #0f172a; line-height: 1.15; }
.cell-item .prof { font-size: 9px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.free { color: #94a3b8; font-size: 10px; font-style: italic; display: block; text-align: center; padding-top: 8px; }
.detail-item { padding: 8px 0; border-bottom: 1px solid #e2e8f0; }
@media (max-width: 900px) { .kpis { grid-template-columns: repeat(2, 1fr); } }
</style>
