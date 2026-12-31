<template>
  <div class="year-repartition-container">
    <div class="container-content">
      <el-alert
        v-if="hasLegacy"
        type="warning"
        show-icon
        :closable="false"
        class="legacy-banner"
      >
        <template #title>Base legacy : année unique sans niveau</template>
        <template #default>
          <span>{{ legacyLabel }} — ventilez-la vers les 3 niveaux pour activer les régimes indépendants (trimestres / semestres).</span>
          <el-button type="warning" plain size="small" class="migrate-btn" @click="showMigration = true">
            Ventiler l'année unique vers 3 niveaux
          </el-button>
        </template>
      </el-alert>

      <el-tabs v-model="activeTab" class="level-tabs">
        <el-tab-pane label="Tous" name="ALL" />
        <el-tab-pane name="PRESCOLAIRE">
          <template #label>
            Préscolaire
            <el-tag size="small" type="success" effect="plain" class="tab-badge">Trimestres</el-tag>
            <el-badge :value="counts.PRESCOLAIRE" :hidden="counts.PRESCOLAIRE === 0" class="tab-count" />
          </template>
        </el-tab-pane>
        <el-tab-pane name="PRIMAIRE">
          <template #label>
            Primaire
            <el-tag size="small" type="success" effect="plain" class="tab-badge">Trimestres</el-tag>
            <el-badge :value="counts.PRIMAIRE" :hidden="counts.PRIMAIRE === 0" class="tab-count" />
          </template>
        </el-tab-pane>
        <el-tab-pane name="SECONDAIRE">
          <template #label>
            Secondaire
            <el-tag size="small" type="warning" effect="plain" class="tab-badge">Semestres</el-tag>
            <el-badge :value="counts.SECONDAIRE" :hidden="counts.SECONDAIRE === 0" class="tab-count" />
          </template>
        </el-tab-pane>
      </el-tabs>

      <div class="actions-row">
        <el-button type="primary" @click="openCreateModal(createLevel)" class="create-btn" :disabled="writeLocked">
          {{ createLabel }}
        </el-button>
        <el-button type="success" @click="openCloneDialog" :disabled="writeLocked || !previousYear">
          Créer {{ nextYearLabel ?? 'N' }} à partir de {{ previousYear?.schoolYear ?? 'N-1' }}
        </el-button>
        <el-select v-model="stateFilter" placeholder="État : tous" class="state-filter" aria-label="Filtrer par état">
          <el-option
            v-for="opt in stateFilterOptions"
            :key="opt.value"
            :label="opt.label"
            :value="opt.value"
          />
        </el-select>
      </div>

      <el-table :data="filteredYears" class="repartition-table" row-key="id" :max-height="'60vh'">
        <el-table-column prop="schoolYear" label="Année Scolaire" />
        <el-table-column label="Niveau" width="150">
          <template #default="scope">
            <el-tag v-if="rowLevel(scope.row)" :type="rowLevel(scope.row) === 'SECONDAIRE' ? 'warning' : 'success'" effect="plain">
              {{ rowLevel(scope.row) }}
            </el-tag>
            <el-tag v-else type="info" effect="plain">Legacy</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="Type">
          <template #default="scope">
            <el-tag :type="scope.row.periodConfigurations.length === 2 ? 'warning' : 'success'" effect="plain" size="small">
              {{ getPeriodType(scope.row.periodConfigurations) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="Périodes">
          <template #default="scope">
            <div v-for="period in scope.row.periodConfigurations" :key="period.name">
              {{ period.name }}: {{ formatDate(period.start) }} - {{ formatDate(period.end) }}
            </div>
          </template>
        </el-table-column>
        <el-table-column label="État" width="170">
          <template #default="scope">
            <el-tooltip
              v-if="yearState(scope.row) === 'past-open'"
              content="Année passée non clôturée — écriture autorisée, pensez à clôturer"
              placement="top"
            >
              <span class="past-open-trigger">
                <el-tag type="warning">Passée ouverte</el-tag>
                <span class="sr-only">Année passée non clôturée — écriture autorisée</span>
              </span>
            </el-tooltip>
            <el-tag v-else :type="stateTagType(yearState(scope.row))">{{ stateLabel(scope.row) }}</el-tag>
            <div v-if="yearState(scope.row) !== 'current' && scope.row.status !== 'closed'" class="set-current">
              <el-tooltip content="Année clôturée — action interdite" :disabled="scope.row.status !== 'closed'">
                <el-button
                  type="primary"
                  link
                  :disabled="isRowClosed(scope.row) || writeLocked"
                  @click="setCurrentYear(scope.row)"
                >
                  Définir
                </el-button>
              </el-tooltip>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="Actions" width="230">
          <template #default="scope">
            <div class="year-actions">
            <el-tooltip content="Année clôturée — modification interdite" :disabled="!isRowClosed(scope.row)">
              <el-button size="small" :disabled="isRowClosed(scope.row)" @click="editRepartition(scope.row)">
                Modifier
              </el-button>
            </el-tooltip>
            <el-tooltip content="Année clôturée — suppression interdite" :disabled="!isRowClosed(scope.row)">
              <el-button size="small" type="danger" :disabled="isRowClosed(scope.row)" @click="deleteRepartition(scope.row)">
                Supprimer
              </el-button>
            </el-tooltip>
            <template v-if="isAdmin">
              <el-button
                v-if="scope.row.status !== 'closed'"
                size="small"
                type="warning"
                @click="closeYear(scope.row)"
              >
                Clôturer
              </el-button>
              <el-button
                v-else
                size="small"
                type="success"
                @click="reopenYear(scope.row)"
              >
                Réouvrir
              </el-button>
            </template>
            <el-button size="small" type="info" plain @click="viewYear(scope.row)">
              Consulter
            </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <el-dialog
        v-model="showModal"
        :title="modalTitle"
        class="modal-dialog"
        :destroy-on-close="true"
        :close-on-click-modal="false"
      >
        <YearRepartitionForm
          v-if="showModal"
          :key="`${createLevel ?? 'ALL'}-${currentRepartition?.id ?? 'new'}`"
          :initial-data="currentRepartition"
          :level="createLevel"
          @submit="handleSubmit"
          @cancel="showModal = false"
        />
      </el-dialog>

      <YearLevelMigrationDialog
        v-model="showMigration"
        :legacy-years="legacyYears"
        :existing="yearRepartitions"
        @done="fetchYearRepartitions"
      />

      <el-dialog
        v-model="showCloneDialog"
        title="Créer l'année N à partir de N-1"
        :close-on-click-modal="false"
        width="520px"
      >
        <p class="clone-source">
          Source : <strong>{{ previousYear?.schoolYear }}</strong>
          → Cible : <strong>{{ nextYearLabel }}</strong>
        </p>
        <el-checkbox v-model="cloneOptions.copyPayment">Copier la configuration des paiements</el-checkbox>
        <el-checkbox v-model="cloneOptions.copyTranches">Copier les tranches</el-checkbox>
        <el-checkbox v-model="cloneOptions.copyGrading">Copier la notation</el-checkbox>
        <el-checkbox v-model="cloneOptions.copyFeeItems">Copier les frais (fee items)</el-checkbox>
        <div v-if="clonePreview" class="clone-preview">
          <el-divider content-position="left">Aperçu</el-divider>
          <p>Paiements : {{ clonePreview.paymentConfigs ?? '–' }} · Tranches : {{ clonePreview.tranches ?? '–' }} · Notation : {{ clonePreview.gradingConfigs ?? '–' }} · Frais : {{ clonePreview.feeItems ?? '–' }}</p>
          <el-alert
            v-if="isPreviewEmpty"
            title="Source vide : rien à copier — le clonage créera l'année cible sans configurations."
            type="warning"
            :closable="false"
            show-icon
          />
        </div>
        <el-alert
          v-if="clonePreview === null && previewLoading"
          title="Chargement de l'aperçu…"
          type="info"
          :closable="false"
          show-icon
        />
        <template #footer>
          <el-button @click="showCloneDialog = false">Annuler</el-button>
          <el-button type="primary" :loading="cloning" @click="confirmClone">Cloner</el-button>
        </template>
      </el-dialog>

      <!-- Contrat validé : modale de suppression enrichie (purge totale).
        Aperçu `yearRepartition:preview-delete` + double confirmation.
        Backend legacy sans preview → mode dégradé (même garde, payload bare id). -->
      <el-dialog
        v-model="showDeleteDialog"
        :title="deleteDialogTitle"
        :close-on-click-modal="false"
        width="620px"
        class="delete-dialog"
        :destroy-on-close="true"
      >
        <div v-if="deleteTarget" class="delete-body">
          <p class="delete-intro">
            Suppression <strong>{{ deleteTarget.schoolYear }}</strong
            ><template v-if="deleteTargetLevel"> ({{ deleteTargetLevel }})</template>
            — purge totale irréversible (configs + données d'origine), sauf
            reconduits rattachés à l'origine.
          </p>

          <el-alert
            v-if="deleteSiblingLevels.length"
            type="warning"
            :closable="false"
            show-icon
            class="delete-alert"
            data-testid="year-delete-whole-year-warning"
          >
            <template #title>Purge année entière — autres niveaux concernés</template>
            <template #default>
              <span>Attention : la purge des paiements couvre l'année entière — les paiements des autres niveaux ({{ deleteSiblingLevels.join(', ') }}) seront aussi supprimés, tandis que leurs configs et leur ligne d'année sont conservées.</span>
            </template>
          </el-alert>

          <el-alert
            v-if="deletePreviewLoading"
            title="Chargement de l'aperçu de purge…"
            type="info"
            :closable="false"
            show-icon
          />
          <el-alert
            v-if="deletePreviewError"
            :title="deletePreviewError"
            type="warning"
            :closable="false"
            show-icon
            class="delete-alert"
          />
          <el-alert
            v-if="isDeleteLegacyMode"
            title="Aperçu indisponible : la purge suivra le contrat total (configs + données d'origine, staged rattachés à O). Confirmez avec le libellé d'année."
            type="info"
            :closable="false"
            show-icon
            class="delete-alert"
          />

          <div v-if="deletePreview" class="delete-counts">
            <el-divider content-position="left">Aperçu de purge</el-divider>
            <ul class="counts-list">
              <li>
                <strong>{{ deletePreview.counts.configs }}</strong> config(s) clonée(s) purgée(s)
                <span v-if="configsDetailLabel" class="muted">({{ configsDetailLabel }})</span>
              </li>
              <li>
                <strong>{{ originDataTotal }}</strong> donnée(s) d'origine purgée(s) :
                {{ deletePreview.counts.payments }} paiement(s),
                {{ deletePreview.counts.absences }} absence(s),
                {{ deletePreview.counts.grades }} note(s)
              </li>
              <li>
                <strong>{{ deletePreview.counts.originStudents }}</strong> élève(s) d'origine supprimé(s)
                <span v-if="deletePreview.counts.originMatricules.length" class="muted">
                  — matricules : {{ originMatriculesLabel }}
                </span>
              </li>
              <li>
                <strong>{{ deletePreview.counts.reattachedToOrigin }}</strong> reconduit(s) rattaché(s) à
                {{ deletePreview.counts.originYear || deletePreview.schoolYear }} (conservés, visibles en réinscription)
              </li>
              <li>
                Affectations profs purgées : <strong>{{ deletePreview.counts.profAssignmentsPurged }}</strong>
                — annuaire conservé<span v-if="!deleteChecks.confirmAnnuaire"> (jamais supprimé par défaut)</span>
              </li>
              <li data-testid="scholarships-cascade-info">
                <strong>{{ scholarshipsCount }}</strong> bourse(s) liée(s) purgée(s) aussi (cascade auto, paiements liés inclus)
              </li>
            </ul>
          </div>

          <div v-if="deleteGuards.length" class="delete-guards">
            <el-divider content-position="left">Gardes</el-divider>
            <el-alert
              v-for="guard in deleteGuards"
              :key="guard.code"
              :type="guard.code === 'SCHOLARSHIPS_EXIST' ? 'error' : 'warning'"
              :closable="false"
              show-icon
              class="delete-alert"
            >
              <template #title>{{ guardTitle(guard) }}</template>
              <template #default>
                <span>{{ guard.message || guardDefaultMessage(guard) }}</span>
                <div class="guard-actions">
                  <el-button
                    v-if="guard.code === 'SCHOLARSHIPS_EXIST'"
                    size="small"
                    type="primary"
                    link
                    @click="goToScholarships"
                  >
                    Voir les bourses ({{ scholarshipsCount }} bourse(s))
                  </el-button>
                  <el-button
                    v-if="guard.code === 'ORPHAN_YEAR'"
                    size="small"
                    type="primary"
                    link
                    @click="proposeOrphanYear(guard)"
                  >
                    Créer l'année d'accueil{{ guard.suggestedYear ? ` ${guard.suggestedYear}` : '' }}
                  </el-button>
                  <el-button
                    v-if="guard.code === 'BACKUP_REQUIRED'"
                    size="small"
                    type="warning"
                    :loading="creatingBackup"
                    @click="createBackupFirst"
                  >
                    {{ deleteBackupId ? `Backup vérifié (${deleteBackupId})` : 'Faire un backup d\u2019abord' }}
                  </el-button>
                </div>
              </template>
            </el-alert>
          </div>

          <el-divider content-position="left">Double confirmation (irréversible)</el-divider>
          <el-checkbox v-model="deleteChecks.understand" class="delete-check">
            Je comprends la purge irréversible ({{ understandTotalLabel }})
          </el-checkbox>
          <el-input
            v-model="deleteConfirmInput"
            :placeholder="deleteConfirmPlaceholder"
            clearable
            class="delete-confirm-input"
            aria-label="Saisir le libellé de confirmation de suppression"
          />
          <div class="delete-hint muted">
            Saisissez <strong>{{ deleteConfirmPlaceholder }}</strong> pour activer la suppression.
          </div>
          <!-- Cascade bourses AUTO (plus de refus SCHOLARSHIPS_EXIST) : ligne d'info
            non modifiable issue du preview. Vieux backend retournant encore
            SCHOLARSHIPS_EXIST → repli erreur claire via garde + toast delete. -->
          <el-alert
            v-if="scholarshipsCount > 0"
            type="info"
            :closable="false"
            show-icon
            class="delete-alert"
            data-testid="scholarships-cascade-notice"
          >
            <template #title>{{ scholarshipsCount }} bourse(s) liée(s) purgée(s) aussi</template>
            <template #default>
              <span>Purge automatique des bourses liées + paiements liés, sans refus.</span>
            </template>
          </el-alert>
          <el-checkbox v-model="deleteChecks.confirmAnnuaire" class="delete-check">
            Supprimer aussi l'annuaire d'origine strict (opt-in, jamais par défaut)
          </el-checkbox>
        </div>

        <template #footer>
          <el-button @click="showDeleteDialog = false">Annuler</el-button>
          <el-button
            v-if="needsBackup && !deleteBackupId"
            type="warning"
            :loading="creatingBackup"
            @click="createBackupFirst"
          >
            Backup d'abord
          </el-button>
          <el-button
            type="danger"
            :loading="deleting"
            :disabled="!canConfirmDelete"
            @click="confirmDelete"
          >
            Supprimer définitivement
          </el-button>
        </template>
      </el-dialog>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, toRaw } from "vue";
import { useRouter } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import YearRepartitionForm from "@/components/schoolYear/YearRepartionForm.vue";
import YearLevelMigrationDialog from "@/components/schoolYear/YearLevelMigrationDialog.vue";
import { format } from 'date-fns';
import { fr } from 'date-fns/locale';
import {
    YearRepartition,
    PeriodConfiguration,
    YearRepartitionResponse,
    YearRepartitionCreateInput,
    YearRepartitionUpdateInput,
    YearCloneOptions,
    YearClonePreview,
    YEAR_CLOSED_CODE,
    YEAR_OUT_OF_RANGE_CODE,
    yearDeleteConfirmLabel,
    type SchoolLevel,
    type YearDeleteGuard,
    type YearDeleteInput,
    type YearDeletePreview,
    type YearDeletePreviewCounts,
} from '@/types/year';
import { normalizeLevel } from '@/types/schoolLevel';
import { yearTemporalState, yearTemporalStateLabel, type YearTemporalState } from '@/utils/schoolYear';
import { useUserStore } from '@/stores/userStore';
import { useYearStore, YEAR_STORAGE_KEY } from '@/stores/yearStore';
import { handleYearClosedError, isYearClosedError } from '@/composables/useYearGuard';

const userStore = useUserStore();
const yearStore = useYearStore();
const isAdmin = computed(() => userStore.hasRole('admin'));
/** Écran d'écriture : verrouillé si l'année active est clôturée. */
const writeLocked = computed(() => yearStore.isClosed);

type LevelTab = 'ALL' | SchoolLevel;
const activeTab = ref<LevelTab>('ALL');
const showMigration = ref(false);

const yearRepartitions = ref<YearRepartitionResponse[]>([]);
const showModal = ref(false);
const currentRepartition = ref<YearRepartition | null>(null);
/** Niveau de création = onglet courant (ALL → PRIMAIRE par défaut). */
const createLevel = computed<SchoolLevel>(() => (activeTab.value === 'ALL' ? 'PRIMAIRE' : activeTab.value));
const createLabel = computed(() =>
  activeTab.value === 'ALL'
    ? 'Créer une Répartition Annuelle'
    : `Créer la répartition ${activeTab.value} (${activeTab.value === 'SECONDAIRE' ? '2 semestres' : '3 trimestres'})`,
);

const rowLevel = (row: YearRepartitionResponse): SchoolLevel | null =>
  normalizeLevel((row as { level?: unknown }).level);

/** État d'une ligne pour le badge `État` : Clôturée / En cours / Passée ouverte / À venir / Active. */
const yearState = (row: YearRepartitionResponse): YearTemporalState => {
  try {
    return yearTemporalState(row as any, new Date());
  } catch {
    return 'unknown';
  }
};

/** Libellé FR du badge `État`. */
const stateLabel = (row: YearRepartitionResponse): string => yearTemporalStateLabel(yearState(row));

/** Couleur du badge `État` (passée ouverte = warning = avertissement). */
const stateTagType = (state: YearTemporalState): 'danger' | 'success' | 'warning' | 'info' => {
  if (state === 'closed') return 'danger';
  if (state === 'current') return 'success';
  if (state === 'past-open') return 'warning';
  return 'info';
};

/** Filtre par état (combiné avec l'onglet niveau). */
type StateFilter = 'ALL' | YearTemporalState;
const stateFilter = ref<StateFilter>('ALL');
const stateFilterOptions: Array<{ value: StateFilter; label: string }> = [
  { value: 'ALL', label: 'État : tous' },
  { value: 'current', label: 'En cours' },
  { value: 'past-open', label: 'Passée ouverte' },
  { value: 'closed', label: 'Clôturée' },
  { value: 'upcoming', label: 'À venir' },
  { value: 'unknown', label: 'Active (sans périodes)' },
];

/** Compteurs par onglet (legacy exclu des 3 niveaux). */
const counts = computed<Record<SchoolLevel, number>>(() => ({
  PRESCOLAIRE: yearRepartitions.value.filter((y) => rowLevel(y) === 'PRESCOLAIRE').length,
  PRIMAIRE: yearRepartitions.value.filter((y) => rowLevel(y) === 'PRIMAIRE').length,
  SECONDAIRE: yearRepartitions.value.filter((y) => rowLevel(y) === 'SECONDAIRE').length,
}));

const legacyYears = computed(() => yearRepartitions.value.filter((y) => rowLevel(y) == null));
const hasLegacy = computed(() => legacyYears.value.length > 0);
const legacyLabel = computed(() =>
  legacyYears.value.map((y) => y.schoolYear).join(', '),
);

const filteredYears = computed(() => {
  const byLevel =
    activeTab.value === 'ALL'
      ? [...yearRepartitions.value]
      : yearRepartitions.value.filter((y) => rowLevel(y) === activeTab.value);
  const byState =
    stateFilter.value === 'ALL' ? byLevel : byLevel.filter((y) => yearState(y) === stateFilter.value);
  return byState.sort((a, b) => a.schoolYear.localeCompare(b.schoolYear));
});

/** Clone N à partir de N-1 (plan V3). */
const showCloneDialog = ref(false);
const cloning = ref(false);
const previewLoading = ref(false);
const clonePreview = ref<YearClonePreview | null>(null);
const cloneOptions = ref<YearCloneOptions>({
  copyPayment: true,
  copyTranches: true,
  copyGrading: true,
  copyFeeItems: true,
});

const sortedYears = computed(() =>
  [...yearRepartitions.value].sort((a, b) => a.schoolYear.localeCompare(b.schoolYear)),
);
/** Année source du clonage : la plus récente (N-1 une fois N créée). */
const previousYear = computed(() => sortedYears.value[sortedYears.value.length - 1] ?? null);
const nextYearLabel = computed(() => {
  if (!previousYear.value) return null;
  const m = /^(\d{4})-(\d{4})$/.exec(previousYear.value.schoolYear.trim());
  if (!m) return null;
  return `${Number(m[1]) + 1}-${Number(m[2]) + 1}`;
});

const isRowClosed = (row: YearRepartitionResponse) => row.status === 'closed';

const modalTitle = computed(() =>
  currentRepartition.value
    ? "Modifier la Répartition Annuelle"
    : `Créer une Répartition Annuelle — ${createLevel.value}`
);

const formatDate = (date: string | Date | null) => {
  if (!date) return '';
  return format(new Date(date), 'dd/MM/yyyy', { locale: fr });
};

const getPeriodType = (periods: PeriodConfiguration[]) => {
  return periods.length === 2 ? 'Semestre' : 'Trimestre';
};

const closeModal = () => {
  showModal.value = false;
  currentRepartition.value = null;
};

const openCreateModal = (level?: SchoolLevel) => {
  if (level) activeTab.value = level;
  currentRepartition.value = null;
  showModal.value = true;
};

const editRepartition = (repartition: YearRepartitionResponse) => {
  // Convertir les dates string en Date pour le formulaire
  const convertedRepartition: YearRepartition = {
    id: repartition.id,
    schoolYear: repartition.schoolYear,
    level: rowLevel(repartition),
    periodConfigurations: repartition.periodConfigurations.map(period => ({
      name: period.name,
      start: period.start,
      end: period.end
    })),
    isCurrent: repartition.isCurrent
  };

  currentRepartition.value = convertedRepartition;
  showModal.value = true;
};

const deleteRepartition = async (repartition: YearRepartitionResponse) => {
  // Guard YEAR_CLOSED : bouton déjà désactivé, early-return défensif (jamais de dialogue).
  if (isRowClosed(repartition)) {
    ElMessage.error(`Année ${repartition.schoolYear} clôturée — suppression interdite (${YEAR_CLOSED_CODE}).`);
    return;
  }
  openDeleteDialog(repartition);
};

/* ------------------------------------------------------------------ */
/* Contrat validé — suppression = purge totale (preview + double conf.) */
/*                                                                     */
/* - `yearRepartition:preview-delete` d'abord (compteurs X/Y/Z/W +      */
/*   guards). Backend legacy sans canal → mode dégradé (payload bare).  */
/* - Double confirmation : case purge irréversible + saisie            */
/*   `SUPPRIMER <année>` ; opt-in séparé annuaire uniquement.           */
/* - Bourses : cascade AUTO (plus de refus SCHOLARSHIPS_EXIST,          */
/*   `onScholarships: 'cascade'` toujours envoyé). Vieux backend        */
/*   retournant encore SCHOLARSHIPS_EXIST → repli erreur claire.        */
/* - `yearRepartition:delete` uniquement avec                          */
/*   `{ id, confirmYear, counts, onScholarships?, confirmAnnuaire?,     */
/*   backupId? }` (nouveau backend) ou bare `id` (legacy).              */
/* ------------------------------------------------------------------ */
const router = (() => {
  try {
    return useRouter();
  } catch {
    return null;
  }
})();
const showDeleteDialog = ref(false);
const deleteTarget = ref<YearRepartitionResponse | null>(null);
const deletePreview = ref<YearDeletePreview | null>(null);
const deletePreviewLoading = ref(false);
const deletePreviewError = ref('');
const isDeleteLegacyMode = ref(false);
const deleting = ref(false);
const creatingBackup = ref(false);
const deleteBackupId = ref('');
const deleteConfirmInput = ref('');
const deleteChecks = ref({ understand: false, confirmAnnuaire: false });

const deleteTargetLevel = computed(() =>
  deleteTarget.value ? rowLevel(deleteTarget.value) : null,
);
/** Décision « purge année entière » : autres lignes ACTIVES (non clôturées)
 * de la même année scolaire avec un niveau différent, issues des années
 * déjà chargées (`yearRepartitions`, aucun nouvel IPC). Sert uniquement
 * à l'avertissement explicite de la modale (pas de nouvelle case :
 * la double confirmation `SUPPRIMER <année>` suffit). */
const deleteSiblingLevels = computed<SchoolLevel[]>(() => {
  const target = deleteTarget.value;
  if (!target) return [];
  const year = (target.schoolYear || '').trim();
  if (!year) return [];
  const targetLevel = rowLevel(target);
  const set = new Set<SchoolLevel>();
  for (const y of yearRepartitions.value) {
    if (y.id === target.id) continue;
    if ((y.schoolYear || '').trim() !== year) continue;
    if ((y as { status?: string }).status === 'closed') continue;
    const lvl = rowLevel(y);
    if (!lvl) continue;
    if (targetLevel && lvl === targetLevel) continue;
    set.add(lvl);
  }
  return [...set].sort();
});
const deleteDialogTitle = computed(() =>
  deleteTarget.value
    ? `Supprimer ${deleteTarget.value.schoolYear} — purge totale irréversible`
    : 'Supprimer l\u2019année — purge totale irréversible',
);
const deleteConfirmPlaceholder = computed(() =>
  deleteTarget.value ? yearDeleteConfirmLabel(deleteTarget.value.schoolYear) : 'SUPPRIMER AAAA-AAAA',
);
const deleteGuards = computed<YearDeleteGuard[]>(() => deletePreview.value?.guards ?? []);
const scholarshipsCount = computed(() => {
  const fromPreview = deletePreview.value?.scholarships?.count;
  if (typeof fromPreview === 'number') return fromPreview;
  return deleteGuards.value.find((g) => g.code === 'SCHOLARSHIPS_EXIST')?.count ?? 0;
});
const needsBackup = computed(() =>
  deleteGuards.value.some((g) => g.code === 'BACKUP_REQUIRED') || deletePreview.value?.backupRequired === true,
);
const configsDetailLabel = computed(() => {
  const detail = deletePreview.value?.counts.configsDetail;
  if (!detail) return '';
  return Object.entries(detail)
    .filter(([, v]) => Number(v) > 0)
    .map(([k, v]) => `${k}: ${v}`)
    .join(' · ');
});
const originDataTotal = computed(() => {
  const c = deletePreview.value?.counts;
  return (c?.payments ?? 0) + (c?.absences ?? 0) + (c?.grades ?? 0);
});
const originMatriculesLabel = computed(() => {
  const list = deletePreview.value?.counts.originMatricules ?? [];
  if (list.length <= 8) return list.join(', ');
  return `${list.slice(0, 8).join(', ')}… (+${list.length - 8})`;
});
const understandTotalLabel = computed(() => {
  const c = deletePreview.value?.counts;
  if (!c) return 'configs + données d\u2019origine';
  return `${c.configs}+${originDataTotal.value}`;
});
const canConfirmDelete = computed(() => {
  if (!deleteTarget.value || deleting.value || deletePreviewLoading.value) return false;
  if (!deleteChecks.value.understand) return false;
  const expected = deleteConfirmPlaceholder.value.trim();
  if (deleteConfirmInput.value.trim() !== expected) return false;
  // Bourses = cascade AUTO : plus de blocage sur garde SCHOLARSHIPS_EXIST
  // (vieux backend → repli erreur claire au delete, jamais de refus opt-in).
  // BACKUP_REQUIRED = simple avertissement (backup recommandé, non réalisé) :
  // la double confirmation (case + saisie SUPPRIMER <année>) suffit, jamais bloquant.
  return true;
});

function guardTitle(guard: YearDeleteGuard): string {
  if (guard.code === 'YEAR_CLOSED') return `Garde ${YEAR_CLOSED_CODE} — année clôturée`;
  if (guard.code === 'SCHOLARSHIPS_EXIST') return `Bourses liées — purge auto (${scholarshipsCount.value} bourse(s))`;
  if (guard.code === 'ORPHAN_YEAR') return 'Garde ORPHAN_YEAR — aucun successeur';
  if (guard.code === 'BACKUP_REQUIRED') return 'Backup recommandé — non réalisé';
  return 'Garde CONFIRMATION_REQUIRED — double confirmation requise';
}

function guardDefaultMessage(guard: YearDeleteGuard): string {
  if (guard.code === 'YEAR_CLOSED') return 'Année clôturée — suppression interdite (lecture seule).';
  if (guard.code === 'SCHOLARSHIPS_EXIST') return 'Vieux backend : ces bourses bloquent encore la suppression (SCHOLARSHIPS_EXIST). La purge auto les supprimera avec les paiements liés — mettez à jour le backend ou retirez-les manuellement.';
  if (guard.code === 'ORPHAN_YEAR') return 'Aucune année d\u2019accueil : créez-la pour rattacher les reconduits, ou purgez sans successeur.';
  if (guard.code === 'BACKUP_REQUIRED') return 'Backup recommandé avant la purge irréversible, non réalisé — la double confirmation suffit pour purger (backup optionnel).';
  return 'Confirmation renforcée requise : cochez « Je comprends la purge irréversible » puis saisissez SUPPRIMER <année> (ex. SUPPRIMER 2025-2026) pour activer la suppression.';
}

function resetDeleteDialog(): void {
  deletePreview.value = null;
  deletePreviewError.value = '';
  isDeleteLegacyMode.value = false;
  deleteConfirmInput.value = '';
  deleteBackupId.value = '';
  deleteChecks.value = { understand: false, confirmAnnuaire: false };
}

function openDeleteDialog(repartition: YearRepartitionResponse): void {
  deleteTarget.value = repartition;
  resetDeleteDialog();
  showDeleteDialog.value = true;
  void fetchDeletePreview();
}

function toFiniteNumber(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

/** Normalise l'aperçu backend (nouveau contrat) + anciens alias, jamais bloquant.
 * Forme réelle `scopeToPreview` : `{ configCounts, dataCounts,
 * students:{counts,originIds,inherited}, professors:{assignmentsC}, guards:{...} }`.
 * Sans elle, le primaire `yearRepartition:preview-delete` paraissait inexploitable
 * et les fallbacks manquants bruitaient la console ("No handler registered"). */
function normalizeBackendScopePreview(
  d: Record<string, unknown>,
  row: YearRepartitionResponse,
): YearDeletePreview | null {
  const cfgRaw = d['configCounts'];
  const dataRaw = d['dataCounts'];
  const studentsRaw = d['students'];
  const hasBackendShape =
    (cfgRaw && typeof cfgRaw === 'object' && !Array.isArray(cfgRaw)) ||
    (dataRaw && typeof dataRaw === 'object' && !Array.isArray(dataRaw)) ||
    (studentsRaw && typeof studentsRaw === 'object' && !Array.isArray(studentsRaw));
  if (!hasBackendShape) return null;
  const cfg = (cfgRaw && typeof cfgRaw === 'object' && !Array.isArray(cfgRaw)
    ? (cfgRaw as Record<string, unknown>) : {});
  const dc = (dataRaw && typeof dataRaw === 'object' && !Array.isArray(dataRaw)
    ? (dataRaw as Record<string, unknown>) : {});
  const st = (studentsRaw && typeof studentsRaw === 'object' && !Array.isArray(studentsRaw)
    ? (studentsRaw as { counts?: unknown; originIds?: unknown; inherited?: unknown }) : {});
  const prRaw = d['professors'];
  const pr = (prRaw && typeof prRaw === 'object' && !Array.isArray(prRaw)
    ? (prRaw as Record<string, unknown>) : {});
  const guardsRaw = d['guards'];
  const gd = (guardsRaw && typeof guardsRaw === 'object' && !Array.isArray(guardsRaw)
    ? (guardsRaw as Record<string, unknown>) : {});
  const configsDetail: Record<string, number> = {};
  for (const [k, v] of Object.entries(cfg)) configsDetail[k] = toFiniteNumber(v);
  const stCounts = (st.counts && typeof st.counts === 'object' && !Array.isArray(st.counts)
    ? (st.counts as Record<string, unknown>) : {});
  const counts: YearDeletePreviewCounts = {
    configs: Object.values(configsDetail).reduce((a, b) => a + b, 0),
    configsDetail: Object.keys(configsDetail).length ? configsDetail : undefined,
    payments: toFiniteNumber(dc['payments']),
    absences: toFiniteNumber(dc['absences']),
    grades: toFiniteNumber(dc['grade_entries']) + toFiniteNumber(dc['calculated_grades']),
    originStudents: toFiniteNumber(stCounts['origin'] ?? (Array.isArray(st.originIds) ? st.originIds.length : 0)),
    // Backend ne fournit que des ids d'origine (pas de matricules) : ne pas
    // les déguiser en matricules, laisser vide (compteur seul fait foi).
    originMatricules: [],
    reattachedToOrigin: toFiniteNumber(stCounts['inherited'] ?? (Array.isArray(st.inherited) ? st.inherited.length : 0)),
    originYear: row.schoolYear,
    profAssignmentsPurged: toFiniteNumber(pr['assignmentsC'] ?? dc['assignments']),
    directoryKept: true,
  };
  const guards: YearDeleteGuard[] = [];
  if (gd['YEAR_CLOSED'] === true) guards.push({ code: 'YEAR_CLOSED' });
  const schN = toFiniteNumber(gd['SCHOLARSHIPS_EXIST']);
  if (schN > 0) guards.push({ code: 'SCHOLARSHIPS_EXIST', count: schN });
  if (gd['ORPHAN_YEAR'] === true) guards.push({ code: 'ORPHAN_YEAR' });
  if (gd['BACKUP_REQUIRED'] === true) guards.push({ code: 'BACKUP_REQUIRED' });
  return {
    schoolYear: typeof d['schoolYear'] === 'string' ? (d['schoolYear'] as string) : row.schoolYear,
    level: rowLevel(row),
    counts,
    guards,
    scholarships: schN > 0 ? { count: schN } : undefined,
    backupRequired: gd['BACKUP_REQUIRED'] === true,
    orphanSuggestion: typeof d['orphanSuggestion'] === 'string'
      ? (d['orphanSuggestion'] as string)
      : typeof d['suggestedYear'] === 'string' ? (d['suggestedYear'] as string) : null,
    rawMessage: typeof d['message'] === 'string' ? (d['message'] as string) : undefined,
  };
}

/** Normalise l'aperçu backend (nouveau contrat) + anciens alias, jamais bloquant. */
function normalizeDeletePreview(data: unknown, row: YearRepartitionResponse): YearDeletePreview | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  // Contrat réel backend d'abord (sinon le primaire paraissait vide → fallbacks bruités).
  const backend = normalizeBackendScopePreview(d, row);
  if (backend) {
    const errCode = typeof d['error'] === 'string' ? (d['error'] as string) : '';
    if (errCode.includes('SCHOLARSHIPS_EXIST') && !backend.guards.some((g) => g.code === 'SCHOLARSHIPS_EXIST')) {
      const m = /SCHOLARSHIPS_EXIST:(\d+)/.exec(errCode);
      const n = m ? Number(m[1]) : toFiniteNumber(d['scholarships']);
      backend.guards.push({ code: 'SCHOLARSHIPS_EXIST', count: n });
      backend.scholarships = { count: n };
    }
    if (d['backupRequired'] === true && !backend.guards.some((g) => g.code === 'BACKUP_REQUIRED')) {
      backend.guards.push({ code: 'BACKUP_REQUIRED' });
      backend.backupRequired = true;
    }
    if (errCode.includes('CONFIRMATION_REQUIRED') && !backend.guards.some((g) => g.code === 'CONFIRMATION_REQUIRED')) {
      backend.guards.push({
        code: 'CONFIRMATION_REQUIRED',
        message: typeof d['message'] === 'string' ? (d['message'] as string) : undefined,
      });
    }
    return backend;
  }
  const pickCounts = (src: Record<string, unknown>): YearDeletePreviewCounts | null => {
    const get = (...keys: string[]): number | undefined => {
      for (const k of keys) {
        const v = src[k];
        if (typeof v === 'number' && Number.isFinite(v)) return v;
      }
      return undefined;
    };
    const getList = (...keys: string[]): string[] => {
      for (const k of keys) {
        const v = src[k];
        if (Array.isArray(v)) return v.map((x) => String(x)).filter(Boolean);
      }
      return [];
    };
    const configs = get('configs', 'configsTotal', 'totalConfigs');
    const payments = get('payments', 'paymentCount', 'totalPayments');
    const absences = get('absences', 'absenceCount', 'totalAbsences');
    const grades = get('grades', 'notes', 'gradeCount', 'totalGrades');
    const originStudents = get('originStudents', 'originStudentCount', 'studentsOrigin', 'deletedStudents');
    const reattached = get('reattachedToOrigin', 'reattached', 'stagedKept', 'keptStaged');
    const profPurged = get('profAssignmentsPurged', 'profAssignments', 'teachingPurged');
    if (
      configs == null && payments == null && absences == null && grades == null &&
      originStudents == null && reattached == null && profPurged == null
    ) return null;
    const detailRaw = src['configsDetail'] ?? src['configs_detail'] ?? src['purged'];
    const configsDetail = detailRaw && typeof detailRaw === 'object' && !Array.isArray(detailRaw)
      ? Object.fromEntries(
        Object.entries(detailRaw as Record<string, unknown>)
          .map(([k, v]) => [k, toFiniteNumber(v)]),
      )
      : undefined;
    return {
      configs: toFiniteNumber(configs ?? (configsDetail ? Object.values(configsDetail).reduce((a, b) => a + b, 0) : 0)),
      configsDetail,
      payments: toFiniteNumber(payments),
      absences: toFiniteNumber(absences),
      grades: toFiniteNumber(grades),
      originStudents: toFiniteNumber(originStudents),
      originMatricules: getList('originMatricules', 'matricules', 'deletedMatricules'),
      reattachedToOrigin: toFiniteNumber(reattached),
      originYear: typeof src['originYear'] === 'string' ? (src['originYear'] as string) : row.schoolYear,
      profAssignmentsPurged: toFiniteNumber(profPurged),
      directoryKept: src['directoryKept'] !== false,
    };
  };
  const rootCounts = pickCounts(d)
    ?? (d['counts'] && typeof d['counts'] === 'object' ? pickCounts(d['counts'] as Record<string, unknown>) : null);
  if (!rootCounts) return null;
  const guardsRaw = Array.isArray(d['guards']) ? (d['guards'] as Array<string | YearDeleteGuard>) : [];
  const guards: YearDeleteGuard[] = guardsRaw
    .map((g): YearDeleteGuard | null => {
      if (typeof g === 'string') {
        if (g === 'YEAR_CLOSED' || g === 'SCHOLARSHIPS_EXIST' || g === 'ORPHAN_YEAR' || g === 'BACKUP_REQUIRED' || g === 'CONFIRMATION_REQUIRED') {
          return { code: g };
        }
        return null;
      }
      if (g && typeof g === 'object' && typeof (g as { code?: unknown }).code === 'string') {
        const code = (g as { code: string }).code as YearDeleteGuard['code'];
        if (code === 'YEAR_CLOSED' || code === 'SCHOLARSHIPS_EXIST' || code === 'ORPHAN_YEAR' || code === 'BACKUP_REQUIRED' || code === 'CONFIRMATION_REQUIRED') {
          return g as YearDeleteGuard;
        }
      }
      return null;
    })
    .filter((g): g is YearDeleteGuard => g != null);
  // Formes plates historiques : `error: 'SCHOLARSHIPS_EXIST'` + `scholarships: n`.
  const errCode = typeof d['error'] === 'string' ? (d['error'] as string) : '';
  if (errCode.includes('SCHOLARSHIPS_EXIST') && !guards.some((g) => g.code === 'SCHOLARSHIPS_EXIST')) {
    const m = /SCHOLARSHIPS_EXIST:(\d+)/.exec(errCode);
    guards.push({ code: 'SCHOLARSHIPS_EXIST', count: m ? Number(m[1]) : toFiniteNumber(d['scholarships']) });
  }
  if (d['backupRequired'] === true && !guards.some((g) => g.code === 'BACKUP_REQUIRED')) {
    guards.push({ code: 'BACKUP_REQUIRED' });
  }
  if (errCode.includes('CONFIRMATION_REQUIRED') && !guards.some((g) => g.code === 'CONFIRMATION_REQUIRED')) {
    guards.push({
      code: 'CONFIRMATION_REQUIRED',
      message: typeof d['message'] === 'string' ? (d['message'] as string) : undefined,
    });
  }
  const schRaw = d['scholarships'];
  const scholarships = typeof schRaw === 'number'
    ? { count: toFiniteNumber(schRaw) }
    : schRaw && typeof schRaw === 'object'
      ? {
        count: toFiniteNumber((schRaw as { count?: unknown }).count),
        items: (schRaw as { items?: Array<{ id?: number; label?: string }> }).items,
      }
      : guards.some((g) => g.code === 'SCHOLARSHIPS_EXIST')
        ? { count: scholarshipsCountFallback(d) }
        : undefined;
  return {
    schoolYear: typeof d['schoolYear'] === 'string' ? (d['schoolYear'] as string) : row.schoolYear,
    level: rowLevel(row),
    counts: rootCounts,
    guards,
    scholarships,
    backupRequired: guards.some((g) => g.code === 'BACKUP_REQUIRED') || d['backupRequired'] === true,
    orphanSuggestion: typeof d['orphanSuggestion'] === 'string'
      ? (d['orphanSuggestion'] as string)
      : typeof (d['suggestedYear'] as unknown) === 'string' ? (d['suggestedYear'] as string) : null,
    rawMessage: typeof d['message'] === 'string' ? (d['message'] as string) : undefined,
  };
}

function scholarshipsCountFallback(d: Record<string, unknown>): number {
  const direct = toFiniteNumber(d['scholarshipCount'] ?? d['scholarshipsCount']);
  if (direct > 0) return direct;
  const guard = Array.isArray(d['guards'])
    ? (d['guards'] as Array<{ count?: unknown }>).find((g) => typeof g === 'object' && g?.count != null)
    : null;
  return toFiniteNumber(guard?.count);
}

/** `invoke` sans handler → "No handler registered for '…'". Seul ce cas autorise un repli. */
function isNoHandlerRegisteredError(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err ?? '');
  return msg.includes('No handler registered');
}

/**
 * Traçage temporaire "An object could not be cloned" (dev) :
 * - dé-proxifie chaque arg (Vue reactive/proxy → JSON pur) AVANT invoke,
 *   car structured-clone échoue sur les Proxy en ARGUMENT autant qu'en retour ;
 * - log le nom exact du canal fautif en cas d'échec de clonage, puis rethrow.
 * À retirer une fois le canal fautif stabilisé (backup:create / delete suspects).
 */
function toPlainJson<T>(v: T): T {
  try {
    const raw = toRaw(v as unknown);
    return JSON.parse(JSON.stringify(raw ?? null)) as T;
  } catch {
    try {
      return JSON.parse(JSON.stringify(v ?? null)) as T;
    } catch {
      return null as unknown as T;
    }
  }
}

async function tracedInvoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  const plainArgs = args.map((a) => toPlainJson(a));
  try {
    return (await window.ipcRenderer.invoke(channel, ...plainArgs)) as T;
  } catch (err) {
    const msg = String((err as { message?: unknown })?.message ?? err ?? '');
    if (msg.includes('could not be cloned')) {
      console.error(`[IPC-TRACE] canal fautif "${channel}" — structured-clone impossible`, { args: plainArgs, error: msg });
    }
    throw err;
  }
}

const fetchDeletePreview = async (): Promise<void> => {
  const row = deleteTarget.value;
  if (!row?.id) return;
  deletePreviewLoading.value = true;
  deletePreviewError.value = '';
  deletePreview.value = null;
  isDeleteLegacyMode.value = false;
  try {
    const channels = ['yearRepartition:preview-delete', 'yearRepartition:previewDelete', 'year:preview-delete'];
    let handlerSeen = false;
    for (const ch of channels) {
      let res: { success?: boolean; data?: unknown; error?: unknown; message?: unknown } | null | undefined;
      try {
        res = (await tracedInvoke(ch, { id: Number(row.id) })) as typeof res;
      } catch (err) {
        // Repli silencieux UNIQUEMENT sur canal manquant ; toute autre erreur
        // stoppe les essais (pas de bruit console, pas de fallback aveugle).
        if (isNoHandlerRegisteredError(err)) continue;
        deletePreviewError.value = err instanceof Error && err.message
          ? err.message
          : 'Échec de l’aperçu de purge';
        break;
      }
      // Le canal a répondu : le handler existe → plus aucun fallback, même si
      // la charge est inexploitable (évite le bruit "No handler registered").
      handlerSeen = true;
      if (res?.success === false) {
        const code = String(res.error ?? res.message ?? '');
        // Guard serveur direct (ex. YEAR_CLOSED / SCHOLARSHIPS_EXIST) : on l'affiche.
        if (code.includes(YEAR_CLOSED_CODE) || code.includes('SCHOLARSHIPS_EXIST') || code.includes('BACKUP_REQUIRED') || code.includes('ORPHAN_YEAR') || code.includes('CONFIRMATION_REQUIRED')) {
          const norm = normalizeDeletePreview({ ...((res.data as Record<string, unknown> | null) ?? {}), error: res.error, message: res.message }, row);
          if (norm) {
            deletePreview.value = norm;
            return;
          }
        }
        deletePreviewError.value = typeof res.message === 'string' && res.message
          ? res.message
          : 'Aperçu de purge inexploitable';
        break;
      }
      if (res?.success && res?.data) {
        const norm = normalizeDeletePreview(res.data, row);
        if (norm) {
          deletePreview.value = norm;
          return;
        }
        deletePreviewError.value = 'Aperçu de purge inexploitable';
        break;
      }
      deletePreviewError.value = 'Aperçu de purge indisponible';
      break;
    }
    // Handler vu mais aperçu inexploitable → on reste sur le contrat payload
    // complet (pas de legacy bare id, qui provoquerait CONFIRMATION_REQUIRED
    // côté nouveau backend). Legacy seulement si AUCUN canal ne répond.
    if (deletePreview.value) return;
    if (!handlerSeen) {
      // Tous les canaux manquent (backend legacy) : un seul log, mode dégradé.
      console.warn('[YearRepartition] preview-delete indisponible (backend legacy) — mode dégradé');
      isDeleteLegacyMode.value = true;
    }
  } finally {
    deletePreviewLoading.value = false;
  }
};

const createBackupFirst = async (): Promise<void> => {
  creatingBackup.value = true;
  try {
    const res = await tracedInvoke<{ success?: boolean; data?: unknown; message?: string }>('backup:create');
    const id = (res?.data as { id?: string; backupId?: string } | null)?.id
      ?? (res?.data as { backupId?: string } | null)?.backupId
      ?? (typeof res?.data === 'string' ? res.data : '');
    if (res?.success === false) throw new Error(res.message || 'Échec du backup');
    deleteBackupId.value = String(id || `backup-${Date.now()}`);
    ElMessage.success(`Backup vérifié (${deleteBackupId.value}) — vous pouvez purger.`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : 'Échec du backup avant purge');
  } finally {
    creatingBackup.value = false;
  }
};

function goToScholarships(): void {
  // Bourses gérées dans les paiements élèves (réductions) : lien d'audit direct.
  // Router absent en tests unitaires : best-effort silencieux.
  try {
    void router?.push({ name: 'StudentPayments' })?.catch(() => undefined);
  } catch {
    /* sans router (tests) : le compteur + message restent affichés */
  }
}

function proposeOrphanYear(guard: YearDeleteGuard): void {
  const suggestion = guard.suggestedYear || deletePreview.value?.orphanSuggestion || nextYearLabel.value;
  showDeleteDialog.value = false;
  if (suggestion) ElMessage.info(`Créez l'année d'accueil ${suggestion} pour rattacher les reconduits.`);
  openCreateModal(createLevel.value);
}

const confirmDelete = async (): Promise<void> => {
  const row = deleteTarget.value;
  if (!row?.id || !canConfirmDelete.value) return;
  deleting.value = true;
  try {
    // Payload 100% JSON pur : counts réactif (Proxy) dé-proxifié, sinon
    // structured-clone lève "An object could not be cloned" AVANT le main.
    const plainCounts = toPlainJson(deletePreview.value?.counts ?? undefined);
    const payload: YearDeleteInput = {
      id: Number(row.id),
      confirmYear: String(deleteConfirmInput.value.trim()).slice(0, 64),
      counts: plainCounts,
      // Cascade AUTO : purge bourses liées + paiements liés d'office.
      onScholarships: 'cascade',
      confirmAnnuaire: deleteChecks.value.confirmAnnuaire === true,
      ...(deleteBackupId.value ? { backupId: String(deleteBackupId.value).slice(0, 128) } : {}),
    };
    // Nouveau contrat d'abord ; backend legacy (bare id) en repli si preview indisponible.
    let result: { success?: boolean; message?: string; error?: string } | null = null;
    let lastError: unknown = null;
    const attempts: Array<{ channel: string; args: unknown }> = isDeleteLegacyMode.value
      ? [{ channel: 'yearRepartition:delete', args: Number(row.id) }]
      : [
        { channel: 'yearRepartition:delete', args: toPlainJson(payload) },
        { channel: 'yearRepartition:delete', args: toPlainJson({ ...payload, id: Number(row.id) }) },
      ];
    for (const attempt of attempts) {
      try {
        const res = await tracedInvoke<{ success?: boolean; message?: string; error?: string }>(attempt.channel, attempt.args);
        if (res?.success === false) {
          const code = String(res.error ?? res.message ?? '');
          if (code.includes('SCHOLARSHIPS_EXIST')) {
            // Repli vieux backend (nouveau backend purge en auto, jamais ce refus).
            throw new Error(res.message || `Vieux backend : suppression refusée (SCHOLARSHIPS_EXIST) — ${scholarshipsCount.value} bourse(s) liée(s). Mettez à jour le backend pour la purge auto ou retirez les bourses manuellement.`);
          }
          if (code.includes('CONFIRMATION_REQUIRED')) {
            throw new Error(res.message || 'Confirmation renforcée requise : cochez « Je comprends la purge irréversible » puis saisissez SUPPRIMER <année> pour activer la suppression.');
          }
          if (code.includes(YEAR_CLOSED_CODE)) {
            throw new Error(res.message || `Année clôturée — suppression refusée (${YEAR_CLOSED_CODE}).`);
          }
          // Nouveau payload rejeté par backend legacy (`not found`) → repli bare id.
          if (!isDeleteLegacyMode.value && /not found/i.test(code)) {
            lastError = new Error(code);
            const legacy = await tracedInvoke<{ success?: boolean; message?: string; error?: string }>('yearRepartition:delete', Number(row.id));
            if (legacy?.success === false) throw new Error(legacy.message || legacy.error || 'Échec de la suppression');
            result = legacy;
            lastError = null;
            break;
          }
          throw new Error(res.message || res.error || 'Échec de la suppression');
        }
        result = res;
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        // Canal manquant côté backend legacy : repli bare id une fois.
        if (!isDeleteLegacyMode.value && lastError && /not found|indisponible|unknown/i.test(String((lastError as Error)?.message ?? ''))) {
          continue;
        }
        break;
      }
    }
    if (!result || lastError) {
      throw lastError instanceof Error ? lastError : new Error('Échec de la suppression');
    }
    // Message enrichi backend affiché tel quel, refresh listes.
    // L'année supprimée peut être l'année affichée/active : on capture
    // l'id AVANT le refresh pour rebascule (seule une année CLÔTURÉE
    // reste interdite à la suppression — jamais l'année affichée).
    const deletedId = row.id;
    const deletedLabel = row.schoolYear;
    const wasActive = yearStore.activeYearId === deletedId;
    ElMessage.success(result.message || `Année ${deletedLabel} purgée (${understandTotalLabel.value}).`);
    showDeleteDialog.value = false;
    deleteTarget.value = null;
    await fetchYearRepartitions();
    // L'année active a disparu → rebascule auto vers la plus récente
    // restante (persistée), ou état vide propre si aucune. Best-effort,
    // jamais de crash (activeYear null-safe partout).
    if (wasActive) await retargetAfterActiveDelete(deletedId, deletedLabel);
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(error instanceof Error ? error.message : 'Une erreur est survenue');
    }
  } finally {
    deleting.value = false;
  }
};

/**
 * Rebascule l'affichage après suppression de l'année active/affichée.
 * - Restantes → la plus récente (tri `schoolYear` décroissant) via
 *   `setViewYear` (persistée localStorage, lecture pure, même clôturée).
 * - Aucune → `activeYear = null` + clé stockage retirée (état vide propre :
 *   header masqué, `currentSchoolYear === ''`, verrous levés en lecture seule).
 * Best-effort total : aucun throw — l'UI ne crashe jamais si l'année
 * active disparaît (tous les accès `activeYear` sont null-safe).
 */
const retargetAfterActiveDelete = async (deletedId: number, deletedLabel: string): Promise<void> => {
  try {
    // Sécurité : si l'active a déjà changé (ou n'est plus celle supprimée), rien à faire.
    if (yearStore.activeYear != null && yearStore.activeYearId !== deletedId) return;
    // `fetchYearRepartitions` a déjà rafraîchi `yearStore.list` ; repli local sinon.
    const source = yearStore.list.length ? yearStore.list : yearRepartitions.value;
    const remaining = [...source].sort((a, b) => String(b.schoolYear).localeCompare(String(a.schoolYear)));
    if (!remaining.length) {
      yearStore.activeYear = null;
      try {
        localStorage.removeItem(YEAR_STORAGE_KEY);
      } catch {
        /* stockage indisponible : état mémoire seul */
      }
      return;
    }
    const target = remaining[0];
    try {
      await yearStore.setViewYear(target.id);
    } catch {
      // Désync store/liste (list vide côté store) : repli mémoire + persistance directe.
      yearStore.activeYear = target;
      try {
        localStorage.setItem(YEAR_STORAGE_KEY, JSON.stringify(target));
      } catch {
        /* stockage indisponible : état mémoire seul */
      }
    }
    if (target.schoolYear !== deletedLabel) {
      ElMessage.info(`Année ${deletedLabel} supprimée — affichage basculé vers ${target.schoolYear}.`);
    }
  } catch {
    /* best-effort : l'état vide reste affichable sans crash */
  }
};

const handleSubmit = async (data: YearRepartitionCreateInput | YearRepartitionUpdateInput) => {
  try {
    // Vérifier si c'est une mise à jour (l'ID est présent dans les données)
    const isUpdate = 'id' in data && data.id !== undefined;

    // Préparer les données en formatant correctement les dates (+ niveau 3-voies)
    const level = (data as { level?: SchoolLevel | null }).level ?? createLevel.value;
    const formattedData = {
      ...data,
      level,
      periodConfigurations: data.periodConfigurations?.map(period => ({
        name: period.name,
        start: period.start ? new Date(period.start).toISOString() : null,
        end: period.end ? new Date(period.end).toISOString() : null
      })) || []
    };

    let result;

    if (isUpdate) {
      // S'assurer que l'ID est correctement extrait avant de l'envoyer
      const id = (data as any).id;
      // Envoi explicite de l'ID et des données séparément
      result = await window.ipcRenderer.invoke("yearRepartition:update", {
        id,
        data: formattedData
      });
    } else {
      result = await window.ipcRenderer.invoke("yearRepartition:create", formattedData);
    }

    if (!result.success) {
      throw new Error(result.message || (isUpdate ? "Échec de la mise à jour" : "Échec de la création"));
    }

    await fetchYearRepartitions();
    closeModal();
    ElMessage.success("Opération réussie");
  } catch (error) {
    handleYearClosedError(error);
    if (!isYearClosedError(error)) {
      ElMessage.error(error instanceof Error ? error.message : "Échec de l'opération");
    }
    console.error(error);
  }
};

const fetchYearRepartitions = async () => {
  try {
    const result = await tracedInvoke<{ success?: boolean; data?: YearRepartitionResponse[]; message?: string }>("yearRepartition:getAll");
    if (result.success && Array.isArray(result.data)) {
      yearRepartitions.value = result.data;
      yearStore.list = result.data;
    } else {
      throw new Error(result.message || "Échec de la récupération des répartitions");
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : "Impossible de récupérer les répartitions");
    console.error(error);
  }
};

/** Clôture (admin) : `yearRepartition:close`, fallback `year:close`. Irréversible sans admin (réouverture admin + confirm + audit). */
const closeYear = async (repartition: YearRepartitionResponse) => {
  try {
    await ElMessageBox.confirm(
      `Clôturer l'année ${repartition.schoolYear} ? Elle passera en lecture seule (écritures refusées YEAR_CLOSED ; réouverture possible par un admin, tracée en audit).`,
      'Clôturer',
      { confirmButtonText: 'Clôturer', cancelButtonText: 'Annuler', type: 'warning' },
    );
    const res = await invokeYearClose('close', repartition.id);
    if (res?.success === false) throw new Error(res.message || 'Échec de la clôture');
    ElMessage.success(`Année ${repartition.schoolYear} clôturée`);
    await fetchYearRepartitions();
  } catch (error) {
    if (error === 'cancel') return;
    handleYearClosedError(error);
    ElMessage.error(error instanceof Error ? error.message : 'Échec de la clôture');
  }
};

/** Réouverture (admin + confirm + audit) : `yearRepartition:reopen`, fallback `year:reopen`. */
const reopenYear = async (repartition: YearRepartitionResponse) => {
  try {
    await ElMessageBox.confirm(
      `Réouvrir l'année ${repartition.schoolYear} ? L'écriture sera de nouveau autorisée (action admin tracée en audit).`,
      'Réouvrir',
      { confirmButtonText: 'Réouvrir', cancelButtonText: 'Annuler', type: 'warning' },
    );
    const res = await invokeYearClose('reopen', repartition.id);
    if (res?.success === false) throw new Error(res.message || 'Échec de la réouverture');
    ElMessage.success(`Année ${repartition.schoolYear} réouverte`);
    await fetchYearRepartitions();
  } catch (error) {
    if (error === 'cancel') return;
    ElMessage.error(error instanceof Error ? error.message : 'Échec de la réouverture');
  }
};

async function invokeYearClose(
  action: 'close' | 'reopen',
  id: number,
): Promise<{ success?: boolean; message?: string } | null> {
  const channels = action === 'close'
    ? ['yearRepartition:close', 'year:close']
    : ['yearRepartition:reopen', 'year:reopen'];
  let last: unknown = null;
  for (const ch of channels) {
    try {
      return (await window.ipcRenderer.invoke(ch, id)) as { success?: boolean; message?: string };
    } catch (err) {
      last = err;
      continue;
    }
  }
  throw last instanceof Error ? last : new Error(`Canal ${action} indisponible côté backend`);
}

/**
 * Normalise l'aperçu clone : le backend renvoie la forme plate du contrat
 * `YearClonePreview` ({ paymentConfigs, tranches, gradingConfigs, feeItems })
 * + `counts` snake_case détaillé ; les anciens backends renvoyaient
 * `{ counts: {...} }` seul (aperçu vide "–"). Les deux formes sont acceptées.
 */
function normalizePreview(data: unknown): YearClonePreview | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Partial<YearClonePreview> & {
    counts?: Partial<Record<'payment_configs' | 'payment_annual_config' | 'tranches' | 'grading_config' | 'fee_items', number>>;
  };
  const pick = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  const paymentConfigs = pick(d.paymentConfigs) ?? pick(d.counts?.payment_configs);
  const tranches = pick(d.tranches) ?? pick(d.counts?.tranches) ?? pick(d.counts?.payment_annual_config);
  const gradingConfigs = pick(d.gradingConfigs) ?? pick(d.counts?.grading_config);
  const feeItems = pick(d.feeItems) ?? pick(d.counts?.fee_items);
  if (paymentConfigs == null && tranches == null && gradingConfigs == null && feeItems == null) return null;
  return {
    paymentConfigs: paymentConfigs ?? 0,
    tranches: tranches ?? 0,
    gradingConfigs: gradingConfigs ?? 0,
    feeItems: feeItems ?? 0,
  };
}

/** Garde : aperçu entièrement à zéro = source vide (message explicite, pas d'échec aveugle). */
const isPreviewEmpty = computed(() =>
  !!clonePreview.value &&
  (clonePreview.value.paymentConfigs ?? 0) === 0 &&
  (clonePreview.value.tranches ?? 0) === 0 &&
  (clonePreview.value.gradingConfigs ?? 0) === 0 &&
  (clonePreview.value.feeItems ?? 0) === 0,
);

/**
 * B2 : ouvre le dialogue de clonage N ← N-1.
 * Aperçu best-effort (`yearRepartition:clone-preview` → alias V3) ; backend actuel
 * sans preview = dialogue reste utilisable, aperçu proprement désactivé (pas d'erreur).
 */
const openCloneDialog = async () => {
  if (!previousYear.value || !nextYearLabel.value) {
    ElMessage.warning('Aucune année source à cloner');
    return;
  }
  showCloneDialog.value = true;
  clonePreview.value = null;
  previewLoading.value = true;
  try {
    const channels = ['yearRepartition:clone-preview', 'year:clone-preview', 'year:clonePreview'];
    for (const ch of channels) {
      try {
        const res = await window.ipcRenderer.invoke(ch, {
          fromId: previousYear.value.id,
          sourceId: previousYear.value.id,
          newSchoolYear: nextYearLabel.value,
        });
        if (res?.success && res.data) {
          const norm = normalizePreview(res.data);
          if (norm) {
            clonePreview.value = norm;
            break;
          }
          // Succès sans compteurs exploitables : on garde la recherche sur le canal suivant.
          continue;
        }
      } catch {
        continue;
      }
    }
    // Aucun canal preview : désactivé proprement (le clonage reste disponible).
  } finally {
    previewLoading.value = false;
  }
};

/**
 * Normalise le retour clone : le backend `cloneYearConfigs` renvoie
 * `{ id, schoolYear, periodConfigurations, counts, skipped, emptySource, ...flat }`
 * (année cible déjà créée, transactionnelle), l'alias V3 peut renvoyer
 * l'année complète. Retourne `null` si inexploitable.
 */
function normalizeCloneResult(data: unknown, fallbackYear: string): YearRepartitionResponse | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Partial<YearRepartitionResponse> & { schoolYear?: string };
  const id = (d as { id?: number }).id;
  if (typeof id === 'number' && id > 0) return d as YearRepartitionResponse;
  // Ancien backend `{ schoolYear }` seul : année créée côté serveur mais id perdu —
  // on ne fabrique PLUS de stub id:-1 (il provoquait un doublon à l'enregistrement
  // manuel). On signale l'année par son libellé, sans rouvrir le formulaire.
  if (typeof d.schoolYear === 'string' && d.schoolYear) {
    return {
      id: -1,
      schoolYear: d.schoolYear,
      periodConfigurations: Array.isArray(d.periodConfigurations) ? d.periodConfigurations : [],
      isCurrent: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    } as unknown as YearRepartitionResponse;
  }
  void fallbackYear;
  return null;
}

/**
 * B2 : exécute le clonage `yearRepartition:clone` (canonique backend
 * `cloneYearConfigs({ fromId, newSchoolYear, ...options })`), fallback `year:clone`.
 * Le backend crée déjà l'année cible (transactionnel) : en succès on rafraîchit
 * la liste et on affiche le bilan explicite — on ne rouvre PAS le formulaire
 * de création (qui produirait DUPLICATE_SCHOOL_YEAR).
 */
const confirmClone = async () => {
  if (!previousYear.value || !nextYearLabel.value) return;
  const sourceLabel = previousYear.value.schoolYear;
  const targetLabel = nextYearLabel.value;
  cloning.value = true;
  try {
    // Payload bilingue : `fromId`+`newSchoolYear` (backend) + `sourceId` (alias V3).
    const payload = {
      fromId: previousYear.value.id,
      sourceId: previousYear.value.id,
      newSchoolYear: targetLabel,
      ...cloneOptions.value,
    };
    let ok = false;
    let okMessage = '';
    let okEmptySource = false;
    let lastError: unknown = null;
    for (const ch of ['yearRepartition:clone', 'year:clone']) {
      try {
        const res = await window.ipcRenderer.invoke(ch, payload);
        if (res?.success === false) {
          const msg = String(res.message || res.error || '');
          if (msg.includes(YEAR_CLOSED_CODE)) {
            ElMessage.error('Année clôturée — clonage refusé (lecture seule).');
            return;
          }
          // Message explicite backend (Échec du clone A → B : <détail>) préservé tel quel.
          lastError = new Error(msg || 'Échec du clonage');
          continue;
        }
        if (res?.success && res?.data) {
          const norm = normalizeCloneResult(res.data, targetLabel);
          okMessage = String(res.message || `Configurations clonées vers ${targetLabel}`);
          okEmptySource = (res.data as { emptySource?: boolean })?.emptySource === true
            || (res as { error?: string })?.error === 'EMPTY_SOURCE';
          ok = !!norm || /clonée/i.test(okMessage);
          if (!norm && !ok) {
            lastError = new Error(okMessage || 'Réponse de clonage inexploitable');
            continue;
          }
          lastError = null;
          break;
        }
        lastError = new Error('Réponse de clonage vide');
        continue;
      } catch (err) {
        handleYearClosedError(err);
        if (isYearClosedError(err)) return;
        lastError = err;
        continue;
      }
    }
    if (!ok) {
      const detail = lastError instanceof Error ? lastError.message : 'Échec du clonage';
      throw new Error(`Échec du clone ${sourceLabel} → ${targetLabel} : ${detail}`);
    }
    await fetchYearRepartitions();
    showCloneDialog.value = false;
    if (okEmptySource) {
      ElMessage.warning(okMessage);
    } else {
      ElMessage.success(okMessage);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Échec du clonage';
    ElMessage.error(detail.startsWith('Échec du clone') ? detail : `Échec du clone ${sourceLabel} → ${targetLabel} : ${detail}`);
  } finally {
    cloning.value = false;
  }
};



const setCurrentYear = async (repartition: YearRepartitionResponse) => {
  // PROMOTION admin : définit l'année courante côté serveur (isCurrent).
  // Garde plage conservée : hors plage date → YEAR_OUT_OF_RANGE refusé
  // avec message clair (utiliser « Consulter » pour afficher une année
  // passée en lecture). N'est PAS un switch de consultation.
  try {
    await ElMessageBox.confirm(
      `Êtes-vous sûr de vouloir définir ${repartition.schoolYear} comme année scolaire en cours ?`,
      'Confirmation',
      {
        confirmButtonText: 'Oui',
        cancelButtonText: 'Non',
        type: 'warning'
      }
    );


    try {
      const result = await window.ipcRenderer.invoke(
        "yearRepartition:setCurrent",
        repartition.id
      );


      if (result.success) {
        ElMessage.success("Année scolaire en cours mise à jour avec succès");
        // Synchronise l'affichage local SANS re-promotion (view pure,
        // autorise même hors plage/closed en lecture).
        try {
          await yearStore.setViewYear(repartition.id);
        } catch {
          await yearStore.init(null).catch(() => undefined);
        }
      } else {
        console.error("Erreur de définition de l'année courante:", result.error || result.message);
        const code = String((result as { error?: unknown; code?: unknown }).error ?? (result as { code?: unknown }).code ?? result.message ?? '');
        if (code.includes(YEAR_OUT_OF_RANGE_CODE)) {
          ElMessage.error(`Année hors plage à cette date — promotion en cours refusée (${YEAR_OUT_OF_RANGE_CODE}) : seule l’année couvrant aujourd’hui peut être définie en cours. Utilisez « Consulter » pour afficher une année passée en lecture.`);
        } else {
          ElMessage.error(`Erreur: ${result.error || result.message}`);
        }
      }

      // Rafraîchir la liste dans tous les cas pour refléter l'état actuel
      await fetchYearRepartitions();

    } catch (apiError) {
      console.error("Exception lors de l'appel à yearRepartition:setCurrent:", apiError);
      ElMessage.error("Une erreur technique est survenue lors de la définition de l'année scolaire en cours");
      // Essayer quand même de rafraîchir la liste
      await fetchYearRepartitions();
    }
  } catch (error) {
    if (error !== 'cancel') {
      console.error("Erreur dans le processus setCurrentYear:", error);
      ElMessage.error(
        error instanceof Error ? error.message : "Une erreur est survenue"
      );
    }
  }
};

/**
 * CONSULTATION manuelle (VIEW) : affiche l'année en lecture (même passée
 * ou clôturée), SANS promotion isCurrent, SANS refus YEAR_OUT_OF_RANGE.
 * Les écritures sur une année clôturée restent refusées côté backend
 * (YEAR_CLOSED via requireYearWritable) — lectures (élèves/payments) OK.
 */
const viewYear = async (repartition: YearRepartitionResponse) => {
  try {
    await yearStore.setViewYear(repartition.id);
    ElMessage.success(
      `Année ${repartition.schoolYear} affichée${repartition.status === 'closed' ? ' (clôturée — lecture seule)' : ''}`,
    );
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : 'Consultation impossible');
  }
};

fetchYearRepartitions();
</script>

<style scoped>
.year-repartition-container {
  max-width: 75rem;
  width: 95%;
  margin: 0 auto;
  padding: 1.5rem;
  /* FIX GLOBAL SCROLL : page scrollable (hauteur viewport - header). */
  height: calc(100vh - 70px);
  overflow-y: auto;
  box-sizing: border-box;
}

.container-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1rem;
}

.legacy-banner {
  width: 100%;
}

.migrate-btn {
  margin-left: 12px;
}

.level-tabs {
  width: 100%;
}

.tab-badge {
  margin-left: 6px;
}

.tab-count {
  margin-left: 4px;
}

.create-btn {
  width: 100%;
  max-width: 28rem;
}

.actions-row {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  width: 100%;
}

.state-filter {
  width: 220px;
}

.set-current {
  margin-top: 4px;
}

.clone-source {
  margin-bottom: 12px;
}

.clone-preview {
  margin-top: 8px;
}

.repartition-table {
  width: 100%;
}

/* IMAGE 3 — Actions chevauchées : flex wrap + gap, boutons small, Clôturer à la ligne.
 * Scopé à .year-actions uniquement (pas aux autres colonnes du tableau). */
.year-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.year-actions .el-button--small {
  margin-left: 0;
}

.modal-dialog {
  text-align: center;
}

.delete-body {
  text-align: left;
}

.delete-intro {
  margin: 0 0 12px;
}

.delete-alert {
  margin-top: 8px;
}

.delete-counts {
  margin-top: 4px;
}

.counts-list {
  margin: 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.delete-guards {
  margin-top: 4px;
}

.guard-actions {
  margin-top: 6px;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.delete-check {
  display: flex;
  margin: 8px 0;
}

.delete-confirm-input {
  margin-top: 4px;
}

.delete-hint {
  font-size: 12px;
  margin: 4px 0 8px;
}

/* Accessibilité : texte d'avertissement passé-ouvert lisible par les lecteurs
 * d'écran (et les tests textuels), sans changer le visuel. */
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
}

.past-open-trigger {
  position: relative;
  display: inline-flex;
}

:deep(.modal-dialog .el-dialog__body) {
  max-height: 70vh;
  overflow-y: auto;
}

@media (max-width: 768px) {
  .year-repartition-container {
    width: 100%;
    padding: 1rem;
  }
}
</style>
