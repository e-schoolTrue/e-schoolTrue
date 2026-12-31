<template>
  <div class="absence-management">
    <el-container>
      <!-- Sidebar avec les filtres -->
      <el-aside width="320px" class="filters-sidebar">
        <el-scrollbar>
          <el-card class="filter-card">
          <template #header>
            <div class="filter-header">
              <h3><Icon icon="mdi:filter" class="mr-2" /> Filtres</h3>
              <el-button type="primary" text @click="resetFilters">
                Réinitialiser
              </el-button>
            </div>
          </template>

          <el-form :model="filters" label-position="top" class="filter-form">
            <el-form-item label="Période" class="compact-form-item">
              <el-date-picker
                v-model="filters.dateRange"
                type="daterange"
                range-separator="-"
                start-placeholder="Début"
                end-placeholder="Fin"
                :shortcuts="dateShortcuts"
                class="w-full"
              />
            </el-form-item>

            <el-form-item label="Niveau" class="compact-form-item">
              <el-select
                v-model="filters.gradeId"
                placeholder="Sélectionner un niveau"
                clearable
                class="w-full"
              >
                <el-option
                  v-for="grade in grades"
                  :key="grade.id"
                  :label="grade.name"
                  :value="grade.id"
                />
              </el-select>
            </el-form-item>

            <el-form-item label="Type d'absence" class="compact-form-item">
              <el-select
                v-model="filters.absenceType"
                placeholder="Type d'absence"
                clearable
                class="w-full"
              >
                <el-option
                  v-for="type in absenceTypes"
                  :key="type.value"
                  :label="type.label"
                  :value="type.value"
                />
              </el-select>
            </el-form-item>

            <el-form-item label="Recherche élève" class="compact-form-item">
              <el-input
                v-model="filters.studentSearch"
                placeholder="Nom, prénom ou matricule"
                clearable
                class="w-full"
              />
            </el-form-item>
          </el-form>
        </el-card>

        <!-- Statistiques -->
        <el-card class="statistics-card">
          <el-scrollbar>
            <template #header>
              <h3>Statistiques</h3>
            </template>
            <div class="statistics">
              <div class="stat-item">
                <span class="stat-label">Total</span>
                <span class="stat-value">{{ statistics.total }}</span>
              </div>
              <div class="stat-item">
                <span class="stat-label">Justifiées</span>
                <span class="stat-value success">
                  {{ statistics.justified }} ({{ statistics.justifiedPercentage }}%)
                </span>
              </div>
              <div class="stat-item">
                <span class="stat-label">Non justifiées</span>
                <span class="stat-value danger">
                  {{ statistics.unjustified }} ({{ statistics.unjustifiedPercentage }}%)
                </span>
              </div>
            </div>
          </el-scrollbar>
        </el-card>
        </el-scrollbar>
      </el-aside>

      <!-- Contenu principal -->
      <el-main class="main-content">
        <el-card class="absence-list-card">
          <template #header>
            <div class="list-header">
              <div class="header-title">
                <h2>Liste des absences</h2>
              </div>
              <div class="header-actions">
                <el-button-group>
                  <el-button
                    type="primary"
                    @click="showAddDialog = true"
                    class="action-button"
                  >
                    <Icon icon="mdi:plus" class="mr-2" />
                    Nouvelle absence
                  </el-button>
                  <el-button
                    type="success"
                    @click="exportToExcel"
                    class="action-button"
                  >
                    <Icon icon="mdi:download" class="mr-2" />
                    Exporter
                  </el-button>
                </el-button-group>
              </div>
            </div>
          </template>

          <el-table
            :data="paginatedAbsences"
            style="width: 100%"
            height="40vh"
            v-loading="loading"
            stripe
            highlight-current-row
            :header-cell-style="{ background: '#f5f7fa', fontWeight: '600' }"
          >
            <!-- Colonne Élève + Classe -->
            <el-table-column label="Élève" min-width="220" sortable>
              <template #default="{ row }">
                <div class="student-cell">
                  <div class="student-name-row">
                    <Icon icon="mdi:account" class="student-icon" />
                    <span class="student-name">{{ row.student?.firstname }} {{ row.student?.lastname }}</span>
                  </div>
                  <div class="student-meta">
                    <el-tag size="small" type="info" effect="plain">{{ row.grade?.name }}</el-tag>
                    <span class="student-matricule">{{ row.student?.matricule }}</span>
                  </div>
                </div>
              </template>
            </el-table-column>

            <!-- Colonne Date + Type -->
            <el-table-column label="Date & Type" width="220" sortable>
              <template #default="{ row }">
                <div class="date-type-cell">
                  <div class="date-row">
                    <Icon icon="mdi:calendar" class="cell-icon" />
                    <span class="date-text">{{ formatDate(row.date) }}</span>
                  </div>
                  <div class="type-row">
                    <el-tag size="small" :type="getAbsenceTypeTag(row.absenceType)">
                      {{ absenceTypes.find(t => t.value === row.absenceType)?.label }}
                    </el-tag>
                    <span v-if="row.startTime" class="time-range">
                      {{ row.startTime }} - {{ row.endTime }}
                    </span>
                  </div>
                </div>
              </template>
            </el-table-column>

            <!-- Colonne Motif -->
            <el-table-column label="Motif" width="160">
              <template #default="{ row }">
                <el-tooltip :content="row.reason" placement="top" :show-after="300">
                  <el-tag size="small" :type="getReasonTypeTag(row.reasonType)">
                    {{ reasonTypes.find(r => r.value === row.reasonType)?.label }}
                  </el-tag>
                </el-tooltip>
              </template>
            </el-table-column>

            <!-- Colonne Statut -->
            <el-table-column label="Statut" width="140" align="center">
              <template #default="{ row }">
                <div class="status-cell">
                  <el-tag 
                    size="small" 
                    :type="row.justified ? 'success' : 'danger'"
                    :icon="row.justified ? 'CircleCheck' : 'CircleClose'"
                  >
                    {{ row.justified ? 'Justifiée' : 'Non justifiée' }}
                  </el-tag>
                  <Icon 
                    v-if="row.document" 
                    icon="mdi:paperclip" 
                    class="document-indicator"
                    :title="'Document joint'"
                  />
                </div>
              </template>
            </el-table-column>

            <!-- Colonne Actions -->
            <el-table-column label="Actions" width="100" align="center" fixed="right">
              <template #default="{ row }">
                <div class="actions-cell">
                  <el-tooltip content="Voir le document" placement="top" v-if="row.document">
                    <el-button
                      circle
                      size="small"
                      @click="viewDocument(row.document)"
                    >
                      <Icon icon="mdi:eye" />
                    </el-button>
                  </el-tooltip>
                  <el-tooltip content="Télécharger" placement="top" v-if="row.document">
                    <el-button
                      circle
                      size="small"
                      type="success"
                      @click="downloadDocument(row.document)"
                    >
                      <Icon icon="mdi:download" />
                    </el-button>
                  </el-tooltip>
                </div>
              </template>
            </el-table-column>
          </el-table>

          <div class="table-footer">
            <el-pagination
              v-model:current-page="currentPage"
              v-model:page-size="pageSize"
              :page-sizes="[10, 20, 50, 100]"
              layout="total, sizes, prev, pager, next"
              :total="filteredAbsences.length"
              background
            />
          </div>
        </el-card>
      </el-main>
    </el-container>

    <!-- Dialogs -->
    <el-dialog
      v-model="dialogVisible"
      :title="currentDocument?.name"
      width="80%"
      :fullscreen="true"
      destroy-on-close
      class="document-dialog"
    >
      <div class="document-viewer">
        <template v-if="currentDocument?.isPdf">
          <object
            :data="currentDocument.content"
            type="application/pdf"
            width="100%"
            height="100%"
          >
          </object>
        </template>
        <template v-else-if="currentDocument?.isImage">
          <div class="image-container">
            <img
              :src="currentDocument.content"
              alt="Document justificatif"
            />
          </div>
        </template>
        <template v-else>
          <div class="unsupported-format">
            <Icon icon="mdi:file-document-outline" :width="48" />
            <p>Ce type de document ne peut pas être prévisualisé</p>
            <div class="document-info">
              <p v-if="currentDocument?.type">Type de document: {{ currentDocument.type }}</p>
              <p v-if="currentDocument?.name">Nom du fichier: {{ currentDocument.name }}</p>
            </div>
            <el-button 
              type="primary" 
              @click="currentDocument?.id ? downloadDocument({
                id: currentDocument.id,
                name: currentDocument.name || '',
                type: currentDocument.type || ''
              }) : undefined"
              :disabled="!currentDocument?.id"
            >
              Télécharger le document
            </el-button>
            <el-button 
              type="warning" 
              @click="forceViewAsPdf"
              class="mt-2"
            >
              Essayer d'afficher comme PDF
            </el-button>
          </div>
        </template>
      </div>
      <template #footer>
        <div class="dialog-footer">
          <el-button @click="dialogVisible = false">Fermer</el-button>
          <el-button 
            type="primary" 
            @click="currentDocument?.id ? downloadDocument({
              id: currentDocument.id,
              name: currentDocument.name || '',
              type: currentDocument.type || ''
            }) : undefined"
            :disabled="!currentDocument?.id"
          >
            Télécharger
          </el-button>
        </div>
      </template>
    </el-dialog>

    <!-- Dialogue de création d'absence élève -->
    <el-dialog
      v-model="showAddDialog"
      title="Nouvelle absence"
      width="560px"
      destroy-on-close
      @closed="resetAddForm"
    >
      <el-form :model="addForm" label-position="top">
        <el-form-item label="Classe" required>
          <el-select
            v-model="addForm.gradeId"
            placeholder="Sélectionner une classe"
            clearable
            filterable
            class="w-full"
            @change="handleAddGradeChange"
          >
            <el-option
              v-for="grade in grades"
              :key="grade.id"
              :label="grade.name"
              :value="grade.id"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="Élève" required>
          <el-select
            v-model="addForm.studentId"
            placeholder="Sélectionner un élève"
            clearable
            filterable
            class="w-full"
            no-data-text="Aucun élève (chargez / filtrez par classe)"
            @change="handleAddStudentChange"
          >
            <el-option
              v-for="student in filteredAddStudents"
              :key="student.id"
              :label="`${student.firstname} ${student.lastname}${student.grade ? ` - ${student.grade.name}` : ''}`"
              :value="student.id"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="Recherche élève">
          <el-input
            v-model="addStudentSearch"
            placeholder="Filtrer par nom, prénom ou matricule"
            clearable
            class="w-full"
          />
        </el-form-item>

        <el-form-item label="Date" required>
          <el-date-picker
            v-model="addForm.date"
            type="date"
            placeholder="Sélectionner une date"
            format="DD/MM/YYYY"
            value-format="YYYY-MM-DD"
            class="w-full"
          />
        </el-form-item>

        <el-form-item label="Type d'absence" required>
          <el-select
            v-model="addForm.absenceType"
            placeholder="Type d'absence"
            class="w-full"
          >
            <el-option
              v-for="type in absenceTypes"
              :key="type.value"
              :label="type.label"
              :value="type.value"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="Motif" required>
          <el-select
            v-model="addForm.reasonType"
            placeholder="Motif de l'absence"
            class="w-full"
          >
            <el-option
              v-for="reason in reasonTypes"
              :key="reason.value"
              :label="reason.label"
              :value="reason.value"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="Détail du motif">
          <el-input
            v-model="addForm.reason"
            type="textarea"
            :rows="2"
            placeholder="Précisez le motif (optionnel)"
            class="w-full"
          />
        </el-form-item>

        <el-form-item>
          <el-checkbox v-model="addForm.justified">Absence justifiée</el-checkbox>
        </el-form-item>
      </el-form>

      <template #footer>
        <div class="dialog-footer">
          <el-button @click="showAddDialog = false">Annuler</el-button>
          <el-button type="primary" :loading="addLoading" @click="submitAddAbsence">
            Enregistrer
          </el-button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Icon } from '@iconify/vue';
import * as XLSX from 'xlsx';
import { useYearStore } from '@/stores/yearStore';
import { matchesSchoolYearValue } from '@/utils/schoolYear';

interface Grade {
  id: number;
  name: string;
}

interface Absence {
  id: number;
  date: Date;
  reason: string;
  reasonType: string;
  absenceType: string;
  justified: boolean;
  document?: number | null;
  comments?: string;
  startTime?: string;
  endTime?: string;
  parentNotified: boolean;
  student?: {
    id: number;
    firstname: string;
    lastname: string;
    matricule: string;
  };
  grade?: {
    id: number;
    name: string;
  };
  course?: {
    id: number;
    name: string;
  };
  type: 'STUDENT' | 'PROFESSOR';
}

interface Filters {
  dateRange: [Date, Date] | null;
  gradeId: number | null;
  absenceType: string | null;
  justified: boolean | null;
  studentSearch: string;
  courseId: number | null;
  reasonType: string | null;
}

// États
const loading = ref(false);
const showAddDialog = ref(false);
const addLoading = ref(false);
const currentPage = ref(1);
const pageSize = ref(20);
const grades = ref<Grade[]>([]);
const absences = ref<Absence[]>([]);

interface AddStudent {
  id: number;
  firstname: string;
  lastname: string;
  matricule?: string;
  grade?: { id: number; name: string } | null;
}

const studentsForAdd = ref<AddStudent[]>([]);
const addStudentSearch = ref('');
const addForm = ref({
  gradeId: null as number | null,
  studentId: null as number | null,
  date: null as string | null,
  absenceType: 'FULL_DAY' as string,
  reasonType: null as string | null,
  reason: '',
  justified: false
});
const filters = ref<Filters>({
  dateRange: null,
  gradeId: null,
  absenceType: null,
  justified: null,
  studentSearch: '',
  courseId: null,
  reasonType: null
});

// Options pour les sélecteurs
const absenceTypes = [
  { value: 'FULL_DAY', label: 'Journée complète' },
  { value: 'MORNING', label: 'Matin' },
  { value: 'AFTERNOON', label: 'Après-midi' },
  { value: 'COURSE', label: 'Par cours' }
];

const reasonTypes = [
  { value: 'MEDICAL', label: 'Médical' },
  { value: 'FAMILY', label: 'Familial' },
  { value: 'UNAUTHORIZED', label: 'Non autorisé' },
  { value: 'SCHOOL_ACTIVITY', label: 'Activité scolaire' },
  { value: 'OTHER', label: 'Autre' }
];

const dateShortcuts = [
  {
    text: "Aujourd'hui",
    value: () => {
      const today = new Date();
      return [today, today];
    }
  },
  {
    text: 'Cette semaine',
    value: () => {
      const end = new Date();
      const start = new Date();
      start.setDate(start.getDate() - start.getDay());
      return [start, end];
    }
  },
  {
    text: 'Ce mois',
    value: () => {
      const end = new Date();
      const start = new Date(end.getFullYear(), end.getMonth(), 1);
      return [start, end];
    }
  }
];

// Computed properties
const filteredAbsences = computed(() => {
  return absences.value.filter(absence => {
    if (filters.value.dateRange) {
      const [start, end] = filters.value.dateRange;
      const absenceDate = new Date(absence.date);
      if (absenceDate < start || absenceDate > end) return false;
    }

    if (filters.value.gradeId && absence.grade?.id !== filters.value.gradeId) {
      return false;
    }

    if (filters.value.absenceType && absence.absenceType !== filters.value.absenceType) {
      return false;
    }

    if (filters.value.justified !== null && absence.justified !== filters.value.justified) {
      return false;
    }

    if (filters.value.courseId && absence.course?.id !== filters.value.courseId) {
      return false;
    }

    if (filters.value.reasonType && absence.reasonType !== filters.value.reasonType) {
      return false;
    }

    if (filters.value.studentSearch) {
      const searchTerm = filters.value.studentSearch.toLowerCase();
      const studentName = `${absence.student?.firstname} ${absence.student?.lastname} ${absence.student?.matricule}`.toLowerCase();
      if (!studentName.includes(searchTerm)) return false;
    }

    return true;
  });
});

const paginatedAbsences = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value;
  const end = start + pageSize.value;
  return filteredAbsences.value.slice(start, end);
});

const filteredAddStudents = computed(() => {
  const search = addStudentSearch.value.trim().toLowerCase();
  return studentsForAdd.value.filter((student) => {
    if (addForm.value.gradeId && student.grade?.id !== addForm.value.gradeId) {
      return false;
    }
    if (!search) return true;
    const haystack = `${student.firstname} ${student.lastname} ${student.matricule ?? ''}`.toLowerCase();
    return haystack.includes(search);
  });
});

const statistics = computed(() => {
  const total = filteredAbsences.value.length;
  const justified = filteredAbsences.value.filter(a => a.justified).length;
  const unjustified = total - justified;

  return {
    total,
    justified,
    unjustified,
    justifiedPercentage: total ? ((justified / total) * 100).toFixed(1) : '0.0',
    unjustifiedPercentage: total ? ((unjustified / total) * 100).toFixed(1) : '0.0'
  };
});

// Méthodes de chargement des données
const loadGrades = async () => {
  try {
    const result = await window.ipcRenderer.invoke('grade:all');
    if (result?.success) {
      grades.value = result.data;
    } else {
      throw new Error(result?.error || 'Erreur lors du chargement des niveaux');
    }
  } catch (error) {
    console.error('Erreur lors du chargement des niveaux:', error);
    ElMessage.error("Erreur lors du chargement des niveaux");
  }
};

const loadAbsences = async () => {
  loading.value = true;
  try {
    let schoolYear: string | undefined;
    try { schoolYear = useYearStore().currentSchoolYear || undefined; } catch { schoolYear = undefined; }
    const result = await window.ipcRenderer.invoke('absence:allStudent', schoolYear ? { schoolYear } : undefined);
    
    if (result?.success) {
      absences.value = result.data.map((absence: any) => {
        return {
          ...absence,
          date: new Date(absence.date),
          student: absence.student || null,
          grade: absence.grade || null,
          course: absence.course || null,
          justified: Boolean(absence.justified),
          document: absence.document || null,
          startTime: absence.startTime || null,
          endTime: absence.endTime || null,
          parentNotified: Boolean(absence.parentNotified)
        };
      });
    }
  } catch (error) {
    console.error('Erreur détaillée lors du chargement des absences:', error);
    ElMessage.error("Erreur lors du chargement des absences");
  } finally {
    loading.value = false;
  }
};

// Ajouter un watcher pour recharger les absences quand le dialogue se ferme
watch(() => showAddDialog.value, (newValue) => {
  if (!newValue) { // Si le dialogue vient de se fermer
    loadAbsences(); // Recharger les absences
  } else {
    // (Re)charger les élèves à l'ouverture pour une liste à jour
    loadStudentsForAdd();
  }
});

const loadStudentsForAdd = async () => {
  try {
    // Scopé année du menu — serveur fait foi, repli client legacy-aware.
    let schoolYear: string | undefined;
    try { schoolYear = useYearStore().currentSchoolYear || undefined; } catch { schoolYear = undefined; }
    const result = await window.ipcRenderer.invoke('student:all', schoolYear ? {
      page: 1, pageSize: 5000, filters: { schoolYear },
    } : undefined);
    if (result?.success === false) {
      throw new Error(result?.message || result?.error || 'Erreur lors du chargement des élèves');
    }
    const raw = Array.isArray(result?.data) ? result.data : (result?.data?.students ?? []);
    if (!Array.isArray(raw)) return;
    studentsForAdd.value = schoolYear
      ? raw.filter((s: { schoolYear?: string }) => matchesSchoolYearValue(s.schoolYear, schoolYear as string))
      : raw;
  } catch (error) {
    console.error('Erreur lors du chargement des élèves:', error);
    ElMessage.error("Erreur lors du chargement des élèves");
  }
};

const resetAddForm = () => {
  addForm.value = {
    gradeId: null,
    studentId: null,
    date: null,
    absenceType: 'FULL_DAY',
    reasonType: null,
    reason: '',
    justified: false
  };
  addStudentSearch.value = '';
};

const handleAddGradeChange = () => {
  const selected = studentsForAdd.value.find((s) => s.id === addForm.value.studentId);
  if (selected && addForm.value.gradeId && selected.grade?.id !== addForm.value.gradeId) {
    addForm.value.studentId = null;
  }
};

const handleAddStudentChange = (studentId: number | null) => {
  if (studentId == null) return;
  const selected = studentsForAdd.value.find((s) => s.id === studentId);
  if (selected?.grade?.id && !addForm.value.gradeId) {
    addForm.value.gradeId = selected.grade.id;
  }
};

const submitAddAbsence = async () => {
  if (!addForm.value.gradeId) {
    ElMessage.warning('Veuillez sélectionner une classe');
    return;
  }
  if (!addForm.value.studentId) {
    ElMessage.warning('Veuillez sélectionner un élève');
    return;
  }
  if (!addForm.value.date) {
    ElMessage.warning('Veuillez sélectionner une date');
    return;
  }
  if (!addForm.value.absenceType) {
    ElMessage.warning("Veuillez sélectionner un type d'absence");
    return;
  }
  if (!addForm.value.reasonType) {
    ElMessage.warning('Veuillez sélectionner un motif');
    return;
  }

  addLoading.value = true;
  try {
    const reasonLabel = reasonTypes.find((r) => r.value === addForm.value.reasonType)?.label ?? '';
    const payload = {
      studentId: addForm.value.studentId,
      gradeId: addForm.value.gradeId,
      date: new Date(addForm.value.date),
      absenceType: addForm.value.absenceType,
      type: 'STUDENT' as const,
      reason: addForm.value.reason?.trim() || reasonLabel,
      reasonType: addForm.value.reasonType,
      justified: addForm.value.justified,
      parentNotified: false
    };
    const result = await window.ipcRenderer.invoke('absence:add', payload);
    if (result?.success) {
      ElMessage.success('Absence enregistrée avec succès');
      showAddDialog.value = false;
      resetAddForm();
      await loadAbsences();
    } else {
      throw new Error(result?.message || result?.error || "Erreur lors de l'enregistrement de l'absence");
    }
  } catch (error) {
    console.error("Erreur lors de la création de l'absence:", error);
    ElMessage.error(error instanceof Error ? error.message : "Erreur lors de l'enregistrement de l'absence");
  } finally {
    addLoading.value = false;
  }
};

// Gestion des notifications

// Export des données
const exportToExcel = () => {
  try {
    const exportData = filteredAbsences.value.map(absence => ({
      'Date': new Date(absence.date).toLocaleDateString(),
      'Élève': absence.student ? `${absence.student.firstname} ${absence.student.lastname}` : 'N/A',
      'Matricule': absence.student?.matricule || 'N/A',
      'Classe': absence.grade?.name || 'N/A',
      'Type': absenceTypes.find(t => t.value === absence.absenceType)?.label || 'N/A',
      'Motif': reasonTypes.find(r => r.value === absence.reasonType)?.label || 'N/A',
      'Justifiée': absence.justified ? 'Oui' : 'Non',
      'Cours': absence.course?.name || 'N/A',
      'Commentaires': absence.comments || ''
    }));

    const ws = XLSX.utils.json_to_sheet(exportData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Absences');
    
    // Générer le nom du fichier avec la date
    const date = new Date().toISOString().split('T')[0];
    XLSX.writeFile(wb, `absences_${date}.xlsx`);
    
    ElMessage.success("Export réussi");
  } catch (error) {
    ElMessage.error("Erreur lors de l'export");
  }
};

// Réinitialisation des filtres
const resetFilters = () => {
  filters.value = {
    dateRange: null,
    gradeId: null,
    absenceType: null,
    justified: null,
    studentSearch: '',
    courseId: null,
    reasonType: null
  };
  currentPage.value = 1;
};

// Initialisation
onMounted(async () => {
  try {
    await Promise.all([
      loadGrades(),
      loadAbsences(),
      loadStudentsForAdd()
    ]);
  } catch (error) {
    console.error('Erreur lors de l\'initialisation:', error);
    ElMessage.error("Erreur lors de l'initialisation des données");
  }
});

// Méthodes utilitaires
const formatDate = (date: Date) => {
  return new Date(date).toLocaleDateString('fr-FR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
};

const getAbsenceTypeTag = (type: string) => {
  const types: Record<string, string> = {
    'FULL_DAY': 'danger',
    'MORNING': 'warning',
    'AFTERNOON': 'warning',
    'COURSE': 'info'
  };
  return types[type] || 'default';
};

const getReasonTypeTag = (type: string) => {
  const types: Record<string, string> = {
    'MEDICAL': 'success',
    'FAMILY': 'info',
    'UNAUTHORIZED': 'danger',
    'SCHOOL_ACTIVITY': 'warning',
    'OTHER': 'default'
  };
  return types[type] || 'default';
};

// Ajouter la fonction de téléchargement
const downloadDocument = async (documentData: any) => {
  try {
    const result = await window.ipcRenderer.invoke('student:downloadDocument', documentData.id);
    
    if (!result?.success || !result.data?.content) {
      throw new Error('Données du document manquantes ou invalides');
    }

    // Convertir le base64 en blob
    const byteString = atob(result.data.content);
    const byteArray = new Uint8Array(byteString.length);
    for (let i = 0; i < byteString.length; i++) {
      byteArray[i] = byteString.charCodeAt(i);
    }
    
    // Créer et télécharger le blob
    const blob = new Blob([byteArray], { type: result.data.type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = result.data.name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  } catch (error) {
    console.error('Erreur lors du téléchargement:', error);
    ElMessage.error('Erreur lors du téléchargement du document: ' + (error instanceof Error ? error.message : 'Erreur inconnue'));
  }
};

const dialogVisible = ref(false);
const currentDocument = ref<{
  id?: number;
  content?: string;
  type?: string;
  name?: string;
  isPdf?: boolean;
  isImage?: boolean;
} | null>(null);

const viewDocument = async (documentData: any) => {
  try {
    const result = await window.ipcRenderer.invoke('student:downloadDocument', documentData.id);
    if (result?.success && result.data?.content) {
      // Afficher le type de document pour le débogage
      
      // Déterminer si c'est un PDF basé sur le type MIME, l'extension ou le contenu du fichier
      const fileExt = result.data.name?.split('.').pop()?.toLowerCase();
      
      // Vérifier si le contenu commence par %PDF (signature des fichiers PDF)
      const contentSample = result.data.content.substring(0, 10);
      const contentIsPdf = contentSample.includes('%PDF');
      
      const isPdf = 
        result.data.type?.includes('pdf') || 
        result.data.type?.includes('application/pdf') || 
        fileExt === 'pdf' ||
        // Cas spécifique détecté - JUSTIFICATION avec extension pdf
        (result.data.type === 'JUSTIFICATION' && fileExt === 'pdf') ||
        contentIsPdf;
      
      // Déterminer si c'est une image
      const isImage = 
        result.data.type?.includes('image') || 
        ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'svg'].includes(fileExt || '');
      
      // Déterminer le type MIME correct
      let mimeType = result.data.type;
      if (isPdf) {
        mimeType = 'application/pdf';
      } else if (isImage) {
        mimeType = `image/${fileExt || 'jpeg'}`;
      }
      
      const content = `data:${mimeType};base64,${result.data.content}`;

      currentDocument.value = {
        id: documentData.id,
        content: content,
        type: mimeType,
        name: result.data.name,
        isPdf,
        isImage
      };

      dialogVisible.value = true;
    } else {
      ElMessage.error("Erreur lors du chargement du document");
    }
  } catch (error) {
    console.error("Erreur lors du chargement du document:", error);
    ElMessage.error("Une erreur s'est produite lors du chargement du document");
  }
};

const forceViewAsPdf = () => {
  if (!currentDocument.value) return;
  
  
  // Modifier le type pour forcer l'affichage en PDF
  currentDocument.value = {
    ...currentDocument.value,
    type: 'application/pdf',
    isPdf: true,
    isImage: false
  };
};

</script>

<style scoped>
.absence-management {
  height: 100vh;
  background-color: var(--el-bg-color-page);
}



.filters-sidebar {
  padding-right: 20px;
}

.filter-card, .statistics-card {
  margin-bottom: 15px;
  border-radius: 8px;
  box-shadow: var(--el-box-shadow-light);
}

.filter-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 15px;
  height: 40px;
}

:deep(.filter-card .el-card__header),
:deep(.statistics-card .el-card__header) {
  padding: 0;
}

:deep(.filter-card .el-card__body) {
  padding: 12px 5px;
}

:deep(.statistics-card .el-card__body) {
  padding: 5px 0;
}

.filter-header h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
  color: var(--el-text-color-primary);
}

.filter-form {
  padding: 0 10px;
}

.filter-form .el-form-item {
  margin-bottom: 15px;
}

.filter-form .el-form-item:last-child {
  margin-bottom: 5px;
}

.compact-form-item {
  margin-bottom: 10px !important;
}

:deep(.compact-form-item .el-form-item__label) {
  padding-bottom: 2px;
  line-height: 16px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

:deep(.compact-form-item .el-form-item__content) {
  line-height: 1;
}

:deep(.el-date-editor.el-input__wrapper),
:deep(.el-select .el-input__wrapper),
:deep(.el-input .el-input__wrapper) {
  padding: 0 10px;
  height: 32px;
}

:deep(.el-input__inner) {
  font-size: 13px;
}

:deep(.el-date-editor--daterange) {
  width: 100%;
}

:deep(.el-input__wrapper) {
  padding: 0 10px;
}

:deep(.el-form-item__label) {
  padding-bottom: 3px;
  line-height: 18px;
  font-size: 13px;
}

.statistics {
  padding: 5px 15px;
}

.stat-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.stat-item:last-child {
  margin-bottom: 0;
  padding-bottom: 0;
  border-bottom: none;
}

.stat-label {
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.stat-value {
  font-weight: 600;
  font-size: 16px;
}

.stat-value.success {
  color: var(--el-color-success);
}

.stat-value.danger {
  color: var(--el-color-danger);
}

.main-content {
  padding: 0;
}

.absence-list-card {
  height: 100%;
  border-radius: 8px;
  box-shadow: var(--el-box-shadow-light);
}

.list-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 10px;
}

.header-title {
  display: flex;
  align-items: center;
  gap: 12px;
}

.header-title h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 500;
}

.action-button {
  font-weight: 500;
}

.table-footer {
  padding: 20px;
  display: flex;
  justify-content: flex-end;
}

:deep(.el-table) {
  --el-table-border-color: var(--el-border-color-lighter);
  --el-table-header-bg-color: var(--el-fill-color-light);
  --el-table-row-hover-bg-color: var(--el-fill-color-light);
}

:deep(.el-table .el-table__header th) {
  font-weight: 600;
  color: var(--el-text-color-primary);
  background-color: #f5f7fa;
  height: 50px;
}

:deep(.el-table .el-table__row) {
  height: 56px;
}

:deep(.el-table .warning-row) {
  --el-table-tr-bg-color: var(--el-color-warning-light);
}

:deep(.el-table .success-row) {
  --el-table-tr-bg-color: var(--el-color-success-light);
}

/* Nouvelles cellules du tableau restructuré */
.student-cell {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.student-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.student-icon {
  font-size: 16px;
  color: var(--el-color-primary);
}

.student-name {
  font-weight: 600;
  color: var(--el-text-color-primary);
  font-size: 14px;
}

.student-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-left: 24px;
}

.student-matricule {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.date-type-cell {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.date-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.cell-icon {
  font-size: 14px;
  color: var(--el-text-color-secondary);
}

.date-text {
  font-weight: 500;
  font-size: 13px;
  color: var(--el-text-color-primary);
}

.type-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.time-range {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.status-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.document-indicator {
  font-size: 16px;
  color: var(--el-color-primary);
  cursor: help;
}

.actions-cell {
  display: flex;
  gap: 6px;
  justify-content: center;
  align-items: center;
}

.document-link {
  color: var(--el-color-primary);
  text-decoration: none;
  
  &:hover {
    text-decoration: underline;
  }
}

.notification-badge {
  position: relative;
  
  .el-badge__content {
    transform: scale(0.8);
  }
}

/* Styles pour les boutons circulaires d'actions */
:deep(.actions-cell .el-button.is-circle) {
  width: 30px;
  height: 30px;
  padding: 0;
  font-size: 14px;
}

.document-viewer {
  width: 100%;
  height: 80vh;
  display: flex;
  justify-content: center;
  align-items: center;
  background-color: #f5f7fa;
  border-radius: 4px;
  overflow: auto;
  padding: 20px;
}

.unsupported-format {
  text-align: center;
  padding: 2rem;
}

.unsupported-format .el-icon {
  margin-bottom: 1rem;
  color: #909399;
}

.document-info {
  margin: 15px auto;
  padding: 10px;
  background-color: #f0f2f5;
  border-radius: 4px;
  max-width: 400px;
  text-align: left;
  font-size: 12px;
  color: #606266;
}

:deep(.el-dialog__body) {
  padding: 0;
  margin: 10px;
}

:deep(.el-dialog__header) {
  margin-right: 0;
  padding: 16px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.w-full {
  width: 100%;
}

/* Styles pour les icônes */
.mr-1 {
  margin-right: 4px;
}

.mr-2 {
  margin-right: 8px;
}

.icon-container {
  display: inline-flex;
  align-items: center;
}

.image-container {
  width: 100%;
  height: 100%;
  display: flex;
  justify-content: center;
  align-items: center;
  background-color: #f5f7fa;
  border-radius: 4px;
  overflow: hidden;
}

.image-container img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  padding: 10px;
}

:deep(.el-date-picker__shortcuts) {
  padding: 0 8px;
  margin: 0 auto;
}

:deep(.el-date-picker__shortcut) {
  width: auto;
  font-size: 12px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  height: 28px;
}

.mt-2 {
  margin-top: 12px;
}
</style>
