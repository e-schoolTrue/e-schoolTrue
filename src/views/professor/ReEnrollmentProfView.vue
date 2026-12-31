<template>
  <div class="re-enrollment-profs">
    <el-card class="filters-card" shadow="hover">
      <template #header>
        <div class="card-header">
          <span>Réinscriptions profs — {{ sourceYear || '—' }} → {{ targetYear || '—' }}</span>
          <div class="header-actions">
            <el-button type="primary" :icon="Refresh" :loading="loading" @click="loadCandidates">
              Actualiser
            </el-button>
          </div>
        </div>
      </template>
      <el-row :gutter="12" align="middle">
        <!-- Années : AUCUNE UI de sélection — source = N-1 et cible = année par
             date (`findCoveringYear`), calculées en interne. Workflow inter-années
             légitime (réinscription manuelle), PAS un switch de session. -->
        <el-col :xs="24" :sm="8" :md="5">
          <span class="year-flow-text">{{ filters.sourceYear || '—' }} → {{ filters.targetYear || '—' }}</span>
        </el-col>
        <el-col :xs="24" :sm="8" :md="5">
          <el-select v-model="filters.schoolType" placeholder="Type" clearable @change="applyClientFilters">
            <el-option label="Tous" value="all" />
            <el-option label="Primaire" value="PRIMARY" />
            <el-option label="Secondaire" value="SECONDARY" />
          </el-select>
        </el-col>
        <el-col :xs="24" :sm="8" :md="4">
          <el-select v-model="filters.status" placeholder="Statut" @change="applyClientFilters">
            <el-option label="Tous" value="all" />
            <el-option label="À réinscrire" value="pending" />
            <el-option label="Réinscrits (audit)" value="done" />
          </el-select>
        </el-col>
        <el-col :xs="24" :sm="8" :md="5">
          <el-input
            v-model="filters.search"
            placeholder="Rechercher un professeur…"
            clearable
            @input="applyClientFilters"
          >
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
        </el-col>
      </el-row>
      <el-alert
        v-if="!filters.targetYear"
        title="Aucune année cible couvrant aujourd'hui — créez l'année scolaire avant de réinscrire."
        type="warning"
        show-icon
        class="margin-top"
      />
      <!-- Purge totale : origine purgée → les rattachés à O restent affichés (aucun changement métier). -->
      <el-alert
        v-if="isSourcePurged"
        :title="`Année d'origine ${filters.sourceYear} purgée — ${reattachedCount} reconduit(s) rattaché(s) à l'origine affichés sans changement métier (annuaire conservé).`"
        type="warning"
        show-icon
        :closable="false"
        class="margin-top"
      />
    </el-card>

    <el-card class="table-card" shadow="hover">
      <template #header>
        <div class="card-header">
          <span>{{ filtered.length }} candidat(s)</span>
          <el-button
            type="warning"
            :disabled="selected.length === 0 || writeLocked || !filters.targetYear"
            :loading="batchLoading"
            @click="batchReEnroll"
          >
            Réinscrire la sélection ({{ selected.length }})
          </el-button>
        </div>
      </template>
      <el-table
        v-loading="loading"
        :data="filtered"
        border
        stripe
        row-key="id"
        empty-text="Aucun candidat — aucun professeur avec affectation N-1 sans affectation N"
        style="width: 100%"
        @selection-change="selected = $event"
      >
        <el-table-column type="selection" width="45" :selectable="(row: Candidate) => !row.alreadyReEnrolled" />
        <el-table-column label="Professeur" min-width="200">
          <template #default="{ row }">
            <div class="prof-cell">
              <strong>{{ row.firstname }} {{ row.lastname }}</strong>
              <span class="muted">{{ row.matricule || '—' }} · {{ row.sourceLabel }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="Affectation N-1 (reconduite)" min-width="220">
          <template #default="{ row }">
            <span>{{ row.sourceLabel }}</span>
          </template>
        </el-table-column>
        <el-table-column label="Statut" width="120" align="center">
          <template #default="{ row }">
            <el-tag v-if="row.alreadyReEnrolled" type="info" size="small">Réinscrit</el-tag>
            <el-tag v-else type="warning" size="small">À réinscrire</el-tag>
          </template>
        </el-table-column>
        <!-- Rattachement O (purge totale) : affichage seul, sans changement métier. -->
        <el-table-column label="Origine O" width="140" align="center">
          <template #default="{ row }">
            <el-tag v-if="row.originYear" type="success" size="small" effect="plain">
              Rattaché {{ row.originYear }}
            </el-tag>
            <span v-else class="muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="Actions" width="200" fixed="right" align="center">
          <template #default="{ row }">
            <el-button
              type="primary"
              size="small"
              :disabled="row.alreadyReEnrolled || writeLocked || !filters.targetYear"
              @click="reEnroll(row)"
            >
              Réinscrire
            </el-button>
            <el-button size="small" @click="viewProfessor(row)">Voir</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Refresh, Search } from '@element-plus/icons-vue';
import { useYearStore } from '@/stores/yearStore';
import { findCoveringYear, matchesSchoolYearValue } from '@/utils/schoolYear';
import { isYearClosedError, handleYearClosedError } from '@/composables/useYearGuard';
import { YEAR_CLOSED_CODE } from '@/types/year';
import type { YearRepartitionResponse } from '@/types/year';
import type { IProfessorDetails } from '@/types/professor';
import type { ITeachingAssignment } from '@/types/shared';

type TeachingWithYear = ITeachingAssignment & { schoolYear?: string | null };

interface Candidate {
  id: number;
  firstname: string;
  lastname: string;
  matricule: string;
  schoolType: 'PRIMARY' | 'SECONDARY' | 'MIXED' | 'NONE';
  sourceLabel: string;
  alreadyReEnrolled: boolean;
  /** Rattachement à l'origine O (purge totale) — affichage seul, jamais muté ici. */
  originYear?: string | null;
}

interface Filters {
  sourceYear: string;
  targetYear: string;
  schoolType: 'all' | 'PRIMARY' | 'SECONDARY';
  /** Audit : voir les réinscrits sans dupliquer les lignes (filtre client seul). */
  status: 'all' | 'pending' | 'done';
  search: string;
}

const router = useRouter();
const yearStore = useYearStore();

const loading = ref(false);
const batchLoading = ref(false);
const years = ref<YearRepartitionResponse[]>([]);
/** Candidats chargés (source de vérité) — les filtres client s'appliquent dans `filtered`. */
const allCandidates = ref<Candidate[]>([]);
const selected = ref<Candidate[]>([]);

const filters = ref<Filters>({ sourceYear: '', targetYear: '', schoolType: 'all', status: 'all', search: '' });

const sourceYear = computed(() => filters.value.sourceYear);
const targetYear = computed(() => filters.value.targetYear || yearStore.currentSchoolYear);
/** Contrat purge totale (affichage seul) : origine purgée → rattachés à O visibles, sans changement métier. */
const isSourcePurged = computed(() => {
  if (!filters.value.sourceYear || years.value.length === 0) return false;
  return !years.value.some((y) => y.schoolYear === filters.value.sourceYear);
});
const reattachedCount = computed(() =>
  allCandidates.value.filter((c) => (c.originYear ?? '') !== '').length,
);
const writeLocked = computed(() => {
  const target = years.value.find((y) => y.schoolYear === filters.value.targetYear);
  return target?.status === 'closed' || (target == null && yearStore.isClosed);
});

/** Filtres client (type + statut réinscrit + recherche) — sans perte : `allCandidates` intact. */
const filtered = computed(() => {
  const q = filters.value.search.trim().toLowerCase();
  return allCandidates.value
    .filter((c) => (filters.value.schoolType === 'all' ? true : c.schoolType === filters.value.schoolType || c.schoolType === 'MIXED'))
    .filter((c) => (filters.value.status === 'all' ? true : filters.value.status === 'done' ? c.alreadyReEnrolled : !c.alreadyReEnrolled))
    .filter((c) => (q ? `${c.firstname} ${c.lastname} ${c.matricule}`.toLowerCase().includes(q) : true));
});

function teachingSummary(t: TeachingWithYear): string {
  const course = (t as { course?: { name?: string } }).course?.name;
  const cls = (t as { class?: { name?: string } }).class?.name;
  const gradeNames = (t as { gradeNames?: string }).gradeNames;
  const gradeIds = t.gradeIds;
  const classes = gradeNames
    || (Array.isArray(gradeIds) ? gradeIds.join(', ') : (typeof gradeIds === 'string' && gradeIds ? gradeIds : ''))
    || cls
    || '—';
  if (t.schoolType === 'PRIMARY') return `Instituteur - ${cls ?? 'N/A'}`;
  return `Prof. ${course ?? 'N/A'} - Classes: ${classes}`;
}

function rowSchoolType(teachings: TeachingWithYear[]): Candidate['schoolType'] {
  const types = new Set(teachings.map((t) => t.schoolType));
  if (types.size === 0) return 'NONE';
  if (types.size > 1) return 'MIXED';
  const only = [...types][0];
  return only === 'PRIMARY' || only === 'SECONDARY' ? only : 'NONE';
}

async function loadReferentials(): Promise<void> {
  // RÈGLE DATE : cible = année dont today ∈ [start,end] (ouverte uniquement),
  // source = N-1 (prédécesseur trié) de cette année par date. AUCUNE UI de
  // sélection, AUCUN fallback isCurrent/plus récente : vacances/inter-année
  // → cible vide (empty-state).
  const list = await yearStore.fetchList().catch(() => yearStore.list);
  const sorted = [...list].sort((a, b) => a.schoolYear.localeCompare(b.schoolYear));
  years.value = sorted;
  const openList = sorted.filter((y) => (y.status ?? 'active') !== 'closed');
  const dateTarget = findCoveringYear(openList, new Date());
  const loginYear = dateTarget?.schoolYear ?? '';
  filters.value.targetYear = loginYear;
  const targetIdx = sorted.findIndex((y) => y.schoolYear === loginYear);
  filters.value.sourceYear =
    (targetIdx > 0 ? sorted[targetIdx - 1]?.schoolYear : undefined) ?? '';
}

async function loadCandidates(): Promise<void> {
  if (!filters.value.targetYear) {
    await loadReferentials();
  }
  if (!filters.value.targetYear) {
    allCandidates.value = [];
    ElMessage.warning('Aucune année cible couvrant aujourd\'hui');
    return;
  }
  loading.value = true;
  try {
    // 1. Annuaire global (vivier) — `professor:all` sans année = comportement
    // historique inchangé (listes, planning, paie).
    const allRes = await window.ipcRenderer.invoke('professor:all');
    const allProfs: Array<IProfessorDetails & { teaching?: TeachingWithYear[]; originYear?: string | null; originSchoolYear?: string | null; stagedFrom?: string | null }> =
      allRes?.success === false ? [] : (Array.isArray(allRes?.data) ? allRes.data : (allRes ?? []));

    // 2. Déjà réinscrits = profs ayant ≥1 affectation STRICT sur l'année cible
    // (même filtre que le dashboard `getTotalProfessors`).
    const targetIds = new Set<number>();
    try {
      const targetRes = await window.ipcRenderer.invoke('professor:all', { schoolYear: filters.value.targetYear });
      const rows: Array<{ id: number }> =
        targetRes?.success === false ? [] : (Array.isArray(targetRes?.data) ? targetRes.data : []);
      for (const p of rows) {
        if (p?.id != null) targetIds.add(Number(p.id));
      }
    } catch {
      /* année cible illisible : repli sur le test local ci-dessous */
    }

    const targetYear = filters.value.targetYear;
    const sourceYearLabel = filters.value.sourceYear;
    const built: Candidate[] = [];
    for (const p of allProfs) {
      if (p?.id == null) continue;
      // `schoolYear` est mappée par le backend (`mapToProfessorDetails`) mais
      // absente du type frontend historique — cast local ciblé.
      const teachings: TeachingWithYear[] = Array.isArray(p.teaching) ? (p.teaching as TeachingWithYear[]) : [];
      const sourceTeachings = sourceYearLabel
        ? teachings.filter((t) => matchesSchoolYearValue(t?.schoolYear, sourceYearLabel))
        : [];
      // Base à reconduire : N-1 si connue, sinon tout historique. Sans base
      // (jamais affecté) : pas de clone possible — création manuelle via
      // « Nouvelle Inscription » au lieu d'un échec sec.
      const basis = sourceTeachings.length > 0 ? sourceTeachings : teachings;
      if (basis.length === 0) continue;
      // Déjà réinscrit = ≥1 affectation STRICT sur l'année cible (même filtre
      // que le dashboard `getTotalProfessors`) + repli local legacy-aware.
      const hasTargetLocal = teachings.some((t) => matchesSchoolYearValue(t?.schoolYear, targetYear));
      const latest = [...basis].sort((a, b) => Number(b?.id ?? 0) - Number(a?.id ?? 0))[0];
      const already = targetIds.has(Number(p.id)) || hasTargetLocal;
      // Rattachement O (purge totale) : champ backend s'il existe, sinon repli
      // sourceYear quand déjà réinscrit (affichage seul, sans changement métier).
      const stagedOrigin = (p.originYear ?? p.originSchoolYear ?? p.stagedFrom ?? null) as string | null;
      built.push({
        id: Number(p.id),
        firstname: String(p.firstname ?? ''),
        lastname: String(p.lastname ?? ''),
        matricule: String((p as { matricule?: string }).matricule ?? ''),
        schoolType: rowSchoolType(basis),
        sourceLabel: latest ? teachingSummary(latest) : 'Sans affectation',
        alreadyReEnrolled: already,
        originYear: stagedOrigin ?? (already && sourceYearLabel ? sourceYearLabel : null),
      });
    }
    // Vivier : profs avec une base à reconduire (N-1 si connue, sinon tout
    // historique). Le filtre audit `done` révèle les déjà réinscrits
    // (sans dupliquer les lignes) ; `pending` (défaut ci-dessous) isole le vivier.
    allCandidates.value = built;
  } catch (error) {
    console.error('Erreur chargement candidats profs :', error);
    ElMessage.error('Erreur lors du chargement des candidats');
  } finally {
    loading.value = false;
  }
}

/** Les filtres client sont réactifs via `filtered` — rien à recalculer ici. */
function applyClientFilters(): void {
  selected.value = selected.value.filter((s) => filtered.value.includes(s));
}

/**
 * Réinscription via `professor:reEnroll` (canonique backend), payload bilingue
 * `{ professorId, schoolYear|targetSchoolYear }` + `id` de compat.
 * Gère `already:true` (idempotent, succès silencieux) + `YEAR_CLOSED`.
 */
async function invokeReEnroll(row: Candidate): Promise<{ ok: boolean; already: boolean }> {
  const payload = {
    professorId: row.id,
    id: row.id,
    schoolYear: filters.value.targetYear,
    targetSchoolYear: filters.value.targetYear,
  };
  const res = await window.ipcRenderer.invoke('professor:reEnroll', payload);
  if (res?.success === false) {
    const msg = String(res.message || res.error || '');
    const code = String((res as { code?: string }).code || '');
    if (res.data && (res.data as { already?: boolean }).already === true) return { ok: true, already: true };
    if (msg.includes(YEAR_CLOSED_CODE) || code.includes(YEAR_CLOSED_CODE)) {
      throw new Error(YEAR_CLOSED_CODE);
    }
    throw new Error(res.message || res.error || 'Échec de la réinscription');
  }
  const already = Boolean(res?.data && (res.data as { already?: boolean }).already);
  return { ok: true, already };
}

async function reEnroll(row: Candidate): Promise<void> {
  if (row.alreadyReEnrolled || writeLocked.value || !filters.value.targetYear) return;
  // 100% manuel : confirmation explicite obligatoire avant tout `professor:reEnroll`.
  try {
    await ElMessageBox.confirm(
      `Réinscrire ${row.firstname} ${row.lastname} en ${filters.value.targetYear} (reconduction : ${row.sourceLabel}) ?`,
      'Confirmer la réinscription',
      { confirmButtonText: 'Réinscrire', cancelButtonText: 'Annuler', type: 'warning' },
    );
  } catch {
    return;
  }
  try {
    const { already } = await invokeReEnroll(row);
    ElMessage.success(
      already
        ? `${row.firstname} ${row.lastname} déjà réinscrit(e) en ${filters.value.targetYear}`
        : `${row.firstname} ${row.lastname} réinscrit(e) en ${filters.value.targetYear}`,
    );
    await loadCandidates();
  } catch (error) {
    console.error('Réinscription prof impossible :', error);
    handleYearClosedError(error);
    if (!isYearClosedError(error)) {
      ElMessage.error(error instanceof Error ? error.message : 'Échec de la réinscription');
    }
  }
}

async function batchReEnroll(): Promise<void> {
  const todo = selected.value.filter((r) => !r.alreadyReEnrolled);
  if (todo.length === 0 || writeLocked.value || !filters.value.targetYear) return;
  // 100% manuel : confirmation explicite obligatoire avant tout lot.
  try {
    await ElMessageBox.confirm(
      `Réinscrire ${todo.length} professeur(s) en ${filters.value.targetYear} ?`,
      'Confirmer la réinscription en lot',
      { confirmButtonText: 'Réinscrire le lot', cancelButtonText: 'Annuler', type: 'warning' },
    );
  } catch {
    return;
  }
  batchLoading.value = true;
  try {
    // `professor:reEnrollBatch` d'abord (lot serveur, clone idempotent),
    // repli boucle `professor:reEnroll` si canal absent.
    let ok = 0;
    let alreadyCount = 0;
    let batched = false;
    try {
      const res = await window.ipcRenderer.invoke('professor:reEnrollBatch', {
        professorIds: todo.map((r) => r.id),
        schoolYear: filters.value.targetYear,
        targetSchoolYear: filters.value.targetYear,
      });
      if (res?.success === false && (res as { error?: string }).error !== 'BATCH_PARTIAL') {
        const msg = String(res.message || res.error || '');
        if (msg.includes(YEAR_CLOSED_CODE)) throw new Error(YEAR_CLOSED_CODE);
        throw new Error(res.message || res.error || 'Échec du lot');
      }
      const payload = res?.data as { ok?: number; results?: Array<{ already?: boolean; data?: { already?: boolean } }> } | Array<{ already?: boolean; data?: { already?: boolean } }> | undefined;
      const rows = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.results)
          ? payload.results
          : [];
      if (rows.length > 0) {
        alreadyCount = rows.filter((r) => r?.already === true || r?.data?.already === true).length;
        ok = typeof payload !== 'undefined' && !Array.isArray(payload) && typeof payload.ok === 'number'
          ? payload.ok
          : rows.length;
      } else if (res?.success !== false) {
        ok = todo.length;
      } else {
        throw new Error(res.message || res.error || 'Échec du lot');
      }
      batched = true;
    } catch (batchErr) {
      handleYearClosedError(batchErr);
      if (isYearClosedError(batchErr)) throw batchErr;
      if (!String((batchErr as Error)?.message ?? '').includes('Échec du lot')) {
        // Canal absent ou erreur transverse : repli boucle individuelle.
      } else {
        throw batchErr;
      }
    }
    if (!batched) {
      for (const row of todo) {
        try {
          const r = await invokeReEnroll(row);
          ok += 1;
          if (r.already) alreadyCount += 1;
        } catch (err) {
          handleYearClosedError(err);
          if (isYearClosedError(err)) throw err;
          /* on continue le lot, bilan à la fin */
        }
      }
    }
    const suffix = alreadyCount > 0 ? ` (dont ${alreadyCount} déjà réinscrit(s))` : '';
    ElMessage.success(`${ok}/${todo.length} réinscription(s) effectuée(s)${suffix}`);
    await loadCandidates();
    selected.value = [];
  } catch (error) {
    handleYearClosedError(error);
    if (!isYearClosedError(error)) {
      ElMessage.error(error instanceof Error ? error.message : 'Échec des réinscriptions en lot');
    }
  } finally {
    batchLoading.value = false;
  }
}

function viewProfessor(row: Candidate): void {
  void router.push({ name: 'ProfessorDetails', params: { id: String(row.id) } });
}

onMounted(async () => {
  await loadReferentials();
  await loadCandidates();
});
</script>

<style scoped>
.re-enrollment-profs {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
  /* FIX GLOBAL SCROLL : page scrollable (hauteur viewport - header). */
  height: calc(100vh - 70px);
  overflow-y: auto;
  box-sizing: border-box;
  background: var(--app-page-bg-color, #f5f5f5);
}
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.header-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.year-flow-text {
  font-weight: 600;
  color: var(--el-text-color-regular);
  white-space: nowrap;
}
.prof-cell {
  display: flex;
  flex-direction: column;
}
.muted {
  color: #909399;
  font-size: 12px;
}
.margin-top {
  margin-top: 12px;
}
</style>
