<script setup lang="ts">
import { ref, onMounted } from 'vue';
import StudentForm from '@/components/student/student-form.vue';
import FileUploader from '@/components/student/student-file.vue';
import { ElMessage } from 'element-plus';
import { useYearStore } from '@/stores/yearStore';
import type { IStudentData } from '@/types/student';
import type { StudentFormInstance } from '@/components/student/student-form.vue';

const isLoading = ref(false);
const classes = ref([]);
const formRef = ref<StudentFormInstance | null>(null);
const currentSchoolYear = ref('');

const fetchClasses = async () => {
  try {
    const result = await window.ipcRenderer.invoke('grade:all');
    if (result.success) {
      classes.value = result.data;
    } else {
      throw new Error(result.message || 'Échec de la récupération des classes');
    }
  } catch (error) {
    console.error('Erreur lors de la récupération des classes:', error);
    ElMessage.error('Impossible de charger les classes');
  }
};

const fetchCurrentSchoolYear = async () => {
  // Verrou : l'année du login fait foi (readonly). Replis : store → IPC → borne calculée.
  const yearStore = useYearStore();
  if (yearStore.currentSchoolYear) {
    currentSchoolYear.value = yearStore.currentSchoolYear;
    return;
  }
  const storeCurrent = await yearStore.fetchCurrent().catch(() => null);
  if (storeCurrent?.schoolYear) {
    currentSchoolYear.value = storeCurrent.schoolYear;
    return;
  }
  try {
    const result = await window.ipcRenderer.invoke('yearRepartition:getCurrent');
    if (result.success && result.data) {
      currentSchoolYear.value = result.data.schoolYear ?? result.data.year;
    } else {
      console.warn('Impossible de récupérer l\'année scolaire courante, utilisation de la valeur par défaut');
      currentSchoolYear.value = getCurrentSchoolYear();
    }
  } catch (error) {
    console.error('Erreur lors de la récupération de l\'année scolaire:', error);
    currentSchoolYear.value = getCurrentSchoolYear();
  }
};

onMounted(async () => {
  await Promise.all([fetchClasses(), fetchCurrentSchoolYear()]);
});

const saveStudent = async (studentData: IStudentData) => {
  try {
    // Création 100% explicite : année = année courante affichée (login/store),
    // jamais de duplication silencieuse — un seul `save-student` par clic.
    const effectiveYear = currentSchoolYear.value || studentData.schoolYear || '';
    // Préparation des données pour l'envoi
    const preparedData = {
      ...studentData,
      schoolYear: effectiveYear,
      documents: studentData.documents || [],
      photo: studentData.photo || null
    };
    
    const serializedData = JSON.parse(JSON.stringify(preparedData));
    
    const result = await window.ipcRenderer.invoke('save-student', serializedData);
    if (result.success) {
      ElMessage.success('Étudiant enregistré avec succès');
      if (formRef.value) {
        formRef.value.resetForm();
      }
    } else {
      let errorMessage = "Échec de l'enregistrement";
      if (result.message) {
        errorMessage = result.message;
      }
      ElMessage.error(errorMessage);
    }
  } catch (error) {
    console.error('Erreur lors de l\'enregistrement:', error);
    ElMessage.error('Une erreur s\'est produite lors de l\'enregistrement');
  }
};

const handleFileLoaded = async (students: IStudentData[]) => {
  isLoading.value = true;
  
  let successCount = 0;
  let errorCount = 0;
  let defaultedYearCount = 0;
  
  try {
    for (const student of students) {
      try {
        if (!student.schoolYear) defaultedYearCount++;
        // Préparer tous les champs requis avec des valeurs par défaut si nécessaire
        const preparedData = {
          // Champs obligatoires (nettoyer les espaces)
          firstname: (student.firstname || 'Importé').trim(),
          lastname: (student.lastname || 'IMPORTÉ').trim(),
          gradeId: student.gradeId,
          
          // Champs optionnels (parents) - nettoyer les espaces
          fatherFirstname: (student.fatherFirstname || '').trim(),
          fatherLastname: (student.fatherLastname || '').trim(),
          motherFirstname: (student.motherFirstname || '').trim(),
          motherLastname: (student.motherLastname || '').trim(),
          
          // Autres champs optionnels - nettoyer les espaces et normaliser la date
          birthDay: student.birthDay ? new Date(new Date(student.birthDay).setHours(0, 0, 0, 0)) : null,
          birthPlace: (student.birthPlace || '').trim(),
          address: (student.address || '').trim(),
          famillyPhone: (student.famillyPhone || '').trim(),
          personalPhone: (student.personalPhone || '').trim(),
          sex: convertSex(student.sex),
          // Repli tracé : student-file ne devine plus l'année civile ;
          // l'année du login (affichée) s'applique — comptée puis annoncée.
          schoolYear: student.schoolYear || currentSchoolYear.value,
          // Champs vides/null
          documents: [],
          photo: null
        };

        const result = await window.ipcRenderer.invoke('save-student', preparedData);
        
        
        if (result.success) {
          successCount++;
          ElMessage.success(`Étudiant ${preparedData.firstname} ${preparedData.lastname} enregistré avec succès`);
        } else {
          // Vérifier si c'est une erreur de doublon
          if (result.error && result.error.includes('UNIQUE constraint failed')) {
            console.warn(`Étudiant en doublon ignoré: ${preparedData.firstname} ${preparedData.lastname}`);
            ElMessage.warning(`Étudiant en doublon ignoré: ${preparedData.firstname} ${preparedData.lastname}`);
            // Ne pas compter comme une erreur pour les doublons
          } else {
            errorCount++;
            // Message d'erreur détaillé pour les autres erreurs
            const errorMessage = result.error || result.message || 'Échec de l\'enregistrement';
            console.error('Détails de l\'erreur:', result);
            ElMessage.error(`Erreur pour ${preparedData.firstname} ${preparedData.lastname}: ${errorMessage}`);
          }
        }
      } catch (error) {
        errorCount++;
        console.error(`Erreur pour ${student.firstname || 'étudiant'} ${student.lastname || ''}:`, error);
        ElMessage.error(`Erreur pour ${student.firstname || 'étudiant'} ${student.lastname || ''}: ${error instanceof Error ? error.message : 'Erreur inconnue'}`);
        // Continuer avec l'étudiant suivant même en cas d'erreur
      }
    }
    
    // Résumé de l'importation
    if (defaultedYearCount > 0 && currentSchoolYear.value) {
      ElMessage.warning(`${defaultedYearCount} ligne(s) sans année → affectée(s) à ${currentSchoolYear.value} (année du login, à vérifier)`);
    }
    if (successCount > 0) {
      ElMessage.success(`Importation terminée : ${successCount} étudiant(s) importé(s) avec succès`);
    }
    if (errorCount > 0) {
      ElMessage.warning(`${errorCount} étudiant(s) n'ont pas pu être importés`);
    }
  } finally {
    isLoading.value = false;
  }
};

// Fonction utilitaire pour convertir les valeurs de sexe
const convertSex = (value: any): "male" | "female" => {
  if (!value) return "male";
  const sexValue = String(value).toLowerCase();
  return sexValue.includes("f") || sexValue.includes("fille") || sexValue.includes("femme") ? "female" : "male";
};

// Repli civil uniquement si AUCUNE année de login/store/IPC (ne doit pas arriver en session normale).
// L'année de travail reste celle du login (`yearStore.currentSchoolYear`).
const getCurrentSchoolYear = (): string => {
  try {
    const loginYear = useYearStore().currentSchoolYear;
    if (loginYear) return loginYear;
  } catch {
    /* Pinia indisponible : repli civil ci-dessous */
  }
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth(); // 0-11 (janvier = 0)
  
  // Si nous sommes entre janvier et août, l'année scolaire est (année-1)-(année)
  // Si nous sommes entre septembre et décembre, l'année scolaire est (année)-(année+1)
  if (currentMonth < 8) { // Avant septembre
    return `${currentYear-1}-${currentYear}`;
  } else { // Septembre à décembre
    return `${currentYear}-${currentYear+1}`;
  }
};
</script>

<template>
  <el-card :shadow="'hover'" style="border-radius: 8px;">
    <!-- Année courante affichée : la création explicite seule utilise cette année. -->
    <el-alert
      v-if="currentSchoolYear"
      type="info"
      :closable="false"
      show-icon
      :title="`Inscription en année ${currentSchoolYear} — création manuelle uniquement`"
      style="margin-bottom: 12px"
    />
    <el-row :gutter="20" class="main-container">
      <el-col :span="6" class="section-container">
        <FileUploader 
          @fileLoaded="handleFileLoaded"
          :disabled="isLoading"
        />
      </el-col>

      <el-divider direction="vertical" class="divider" />

      <el-col :span="16" class="section-container">
        <student-form 
          ref="formRef"
          :classes="classes" 
          @save="saveStudent" 
        />
      </el-col>
    </el-row>
  </el-card>
</template>

<style scoped>
.header-container {
  margin-bottom: 1.5rem;
  background-color: var(--background-color);
  padding: 1rem;
  border-radius: 8px;
}

.main-container {
  display: flex;
}

.section-container {
  background-color: #fff;
  padding: 1.5rem;
  border-radius: 8px;
  box-shadow: 0 4px 8px rgba(0, 0, 0, 0.1);
  flex: 1;
}

.section-container h3 {
  margin-bottom: 1rem;
  color: var(--text-color);
  font-weight: bold;
}

.title {
  font-size: 1.8rem;
  font-weight: 700;
  color: var(--primary-color);
}

.divider {
  height: 100%;
  border-color: var(--primary-color);
}
</style>
