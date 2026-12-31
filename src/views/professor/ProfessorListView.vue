<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import ProfessorTable from '@/components/professor/professor-table.vue';
import { SCHOOL_TYPE, type ITeachingAssignment } from '@/types/shared';
import type { IProfessorDetails } from '@/types/professor';
import { Icon } from '@iconify/vue';
import { useYearStore } from '@/stores/yearStore';

const router = useRouter();
const yearStore = useYearStore();
const professors = ref<IProfessorDetails[]>([]);
const loading = ref(false);

// Verrou année (comme StudentListView) : le serveur fait foi via
// `schoolYearMatchValues`, jamais de lecture globale ici.
const scopedSchoolYear = () => yearStore.currentSchoolYear || undefined;

const loadProfessors = async () => {
  loading.value = true;
  try {
    const result = await window.ipcRenderer.invoke('professor:all', { schoolYear: scopedSchoolYear() });
    if (result.success) {
      professors.value = result.data;
    } else {
      throw new Error(result.message || 'Erreur lors du chargement des professeurs');
    }
  } catch (error) {
    console.error('Erreur:', error);
    ElMessage.error("Erreur lors du chargement des professeurs");
  } finally {
    loading.value = false;
  }
};

const handleDetail = (professor: IProfessorDetails) => {
  router.push(`/professor/${professor.id}`);
};

const handleEdit = (id: number) => {
  router.push(`/professor/update/${id}`);
};

const handleDelete = async (id: number) => {
  try {
    const result = await window.ipcRenderer.invoke('professor:delete', id);
    if (result.success) {
      ElMessage.success('Professeur supprimé avec succès');
      await loadProfessors();
    } else {
      throw new Error(result.message || 'Erreur lors de la suppression');
    }
  } catch (error) {
    console.error('Erreur:', error);
    ElMessage.error("Erreur lors de la suppression du professeur");
  }
};

const formatTeachingInfo = (professor: IProfessorDetails) => {
  if (!professor.teaching || professor.teaching.length === 0) {
    return 'Non assigné';
  }

  return professor.teaching.map((teaching: ITeachingAssignment) => {
    if (teaching.schoolType === SCHOOL_TYPE.PRIMARY) {
      return `Instituteur - ${teaching.class?.name || 'N/A'}`;
    } else {
      const courseName = teaching.course?.name || 'N/A';
      const rawGradeIds: (number | string)[] = Array.isArray(teaching.gradeIds) ? teaching.gradeIds : (typeof teaching.gradeIds==='string' ? teaching.gradeIds.split(',').filter(Boolean) : []);
      const gradeIdsArr = rawGradeIds.map((v: any) => Number(v)).filter((n: number) => Number.isFinite(n) && n > 0);
      const classes = gradeIdsArr.length > 0 ? gradeIdsArr.join(', ') : (teaching as any).gradeNames ? String((teaching as any).gradeNames) : (Array.isArray((teaching as any).grades) && (teaching as any).grades.length > 0 ? (teaching as any).grades.map((g: any) => g.name).join(', ') : 'Aucune classe');
      return `Professeur de ${courseName} - Classes: ${classes}`;
    }
  }).join(', ');
};

onMounted(async () => {
  try {
    if (!yearStore.initialized) await yearStore.init();
    else if (!yearStore.currentSchoolYear) await yearStore.fetchCurrent().catch(() => null);
  } catch {
    /* fail-open : le serveur tranche */
  }
  await loadProfessors();
});
</script>

<template>
  <div class="professor-list-view">
    <!-- Empty-state 100% manuel : année cible vide (ex. 2026-2027) → aucun
         auto-report, l'utilisateur passe explicitement par Réinscription.
         Total = liste scopée (0 tant qu'aucune réinscription prof manuelle). -->
    <el-empty
      v-if="!loading && professors.length === 0"
      description="Aucun professeur affecté — passez par Réinscription"
    >
      <template #extra>
        <div class="empty-year">Année {{ yearStore.currentSchoolYear || 'courante' }} : aucune création automatique.</div>
        <el-button type="primary" @click="router.push('/professor/re-enrollment')">
          Aller à Réinscription
        </el-button>
      </template>
    </el-empty>
    <professor-table
      :professors="professors"
      :loading="loading"
      @detail="handleDetail"
      @edit="handleEdit"
      @delete="handleDelete"
      :format-teaching="formatTeachingInfo"
    />
    
    <el-button 
      type="primary" 
      class="floating-add-btn" 
      circle
      size="large"
      @click="router.push({ name: 'AddProfessor' })"
      title="Ajouter un professeur"
    >
      <Icon icon="mdi:account-plus" width="24" height="24" />
    </el-button>
  </div>
</template>

<style scoped>
.professor-list-view {
  height: 100vh;
  background-color: #f0f2f5;
  overflow-y: auto;
  padding-bottom: 80px;
}

.floating-add-btn {
  position: fixed;
  bottom: 30px;
  right: 30px;
  z-index: 100;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
}

.empty-year {
  font-size: 13px;
  color: #909399;
  margin-bottom: 12px;
}
</style> 