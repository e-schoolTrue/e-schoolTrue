<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { PaymentConfig, PaymentConfigCreateInput, CustomPaymentConfig, PaymentSchedule, DEFAULT_IMPUTATION_PRIORITY, IMPUTATION_PRIORITY_OPTIONS, type PaymentImputationPriority } from '@/types/payment';
import { useCurrency } from '@/composables/useCurrency';
import { DEFAULT_IMPUTATION_ORDER, normalizeImputationOrder, useImputationOrder } from '@/composables/useImputationOrder';

/** Garde-fou priorité imputation : valeur inconnue → inscription → scolarité → tranches. */
function normalizePaymentPriority(v: unknown): PaymentImputationPriority {
  return v === 'tuition_inscription_tranches' || v === 'inscription_tranches_tuition'
    ? v
    : 'inscription_tuition_tranches';
}
import CurrencyDisplay from '@/components/common/CurrencyDisplay.vue';
import { Delete, Plus, Calendar, Money, Setting } from '@element-plus/icons-vue';
import { ensureUnlock, isAccountingLockError, isNoSecretError, mapAccountingError, openGuardedForm, useAccountingGuard } from '@/composables/useAccountingGuard';
import { strictInvoke } from '@/utils/ipc';
import { buildPaymentConfigList } from '@/utils/paymentConfigList';
import { useYearStore } from '@/stores/yearStore';

/** Garde STRICT avant chaque écriture compta : modale systématique (mot de passe de connexion). */
async function guardAccountingWrite(): Promise<void> {
  try {
    await ensureUnlock({ force: true, fresh: true });
  } catch (guardErr) {
    if (isNoSecretError(guardErr)) {
      ElMessage.warning(mapAccountingError(guardErr));
    }
    throw guardErr;
  }
}

// Assuming Grade has at least id and name
interface Grade {
  id: string;
  name: string;
}

const { currency } = useCurrency();
const yearStore = useYearStore();
/** Garde comptable via façade (modale mot de passe de connexion systématique). */
const accountingGuard = useAccountingGuard();
const activeTab = ref('fees');
const paymentConfigs = ref<PaymentConfig[]>([]);
/** IDs réellement configurés en DB (payment:getConfigs) — seule source de vérité pour EMPTY_SOURCE.
 * paymentConfigs contient aussi des lignes "vide" (montants 0) pour les classes sans config ;
 * ne jamais déduire "vide" depuis prix==0 (une structure sans prix est légitime). */
const configuredNormal = ref<Set<string>>(new Set());
const customPaymentConfigs = ref<CustomPaymentConfig[]>([]);
const grades = ref<Grade[]>([]);

/** Normalisation d'identifiant — `String(Number())` pour comparer `===` sans `==`. */
const normId = (v: unknown): string => String(Number(v));

/** Année courante (login) — clé de partition des customs. */
const currentYear = computed(() => yearStore.currentSchoolYear || '');

/** Clé naturelle custom : `gradeId|schoolYear` (année courante). */
const customKey = (gradeId: unknown, schoolYear: unknown): string =>
  `${normId(gradeId)}|${String(schoolYear ?? '').trim()}`;

/** Customs dédoublonnés : Map(gradeId|schoolYear → last). Les doublons historiques
 *  (multi-années / legacy sans schoolYear) sont fusionnés, dernier en date conservé. */
const dedupedCustom = computed<CustomPaymentConfig[]>(() => {
  const map = new Map<string, CustomPaymentConfig>();
  for (const c of customPaymentConfigs.value) {
    map.set(customKey(c.gradeId, (c as { schoolYear?: unknown }).schoolYear ?? currentYear.value), c);
  }
  return [...map.values()];
});

/** Clés en double (>1 occurrence) → badge « Doublon fusionné » dans le tableau. */
const mergedKeys = computed<Set<string>>(() => {
  const counts = new Map<string, number>();
  for (const c of customPaymentConfigs.value) {
    const k = customKey(c.gradeId, (c as { schoolYear?: unknown }).schoolYear ?? currentYear.value);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, n]) => n > 1).map(([k]) => k));
});

/** Coexistence normale/custom : une config NORMALE (montants) et une config
 *  CUSTOM (échéancier) coexistent par classe — jamais de verrouillage croisé.
 *  Le sélecteur custom reste libre ; seul l'existant custom déclenche un
 *  tag d'info + upsert systématique (jamais de modale Écraser/Éditer ;
 *  repli silencieux overwrite:true conservé pour vieux backend). */
const customGradeIds = computed<Set<string>>(() => new Set(
  dedupedCustom.value.map((c) => normId(c.gradeId))
));

/** Custom existant (année courante dédoublonnée) pour une classe — upsert/édition. */
const existingCustomForGrade = (gradeId: unknown): CustomPaymentConfig | undefined =>
  dedupedCustom.value.find((c) => normId(c.gradeId) === normId(gradeId));
const isLoading = ref(false);
const isSaving = ref(false);
const showModal = ref(false);
const showCustomConfigModal = ref(false);
const currentPaymentConfig = ref<PaymentConfig>({ 
  classId: '',
  className: '',
  annualAmount: 0,
  inscriptionFee: 0,
  reInscriptionFee: 0,
  allowScholarship: false,
  scholarshipPercentages: [],
  scholarshipCriteria: ''
});

// Custom payment configuration states
const currentCustomConfig = ref<CustomPaymentConfig>({
  gradeId: 0,
  name: '',
  paymentType: 'monthly',
  totalAnnualAmount: 0,
  isDefault: false,
  monthlyConfig: {
    numberOfMonths: 10,
    startMonth: 9,
    monthlyAmount: 0,
    excludedMonths: [7, 8],
    paymentImputationOrder: DEFAULT_IMPUTATION_ORDER,
    paymentPriority: DEFAULT_IMPUTATION_PRIORITY
  },
  installmentConfig: {
    numberOfInstallments: 3,
    installments: []
  },
  customSchedule: {
    schedules: []
  }
});

const monthNames = [
  'Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
  'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'
];

// Fonction utilitaire pour nettoyer l'objet avant l'envoi via IPC
const serializeForIPC = (obj: any): any => {
  return JSON.parse(JSON.stringify(obj, (_key, value) => {
    // Convertir les dates en strings ISO
    if (value instanceof Date) {
      return value.toISOString();
    }
    // Filtrer les valeurs undefined
    if (value === undefined) {
      return null;
    }
    return value;
  }));
};

const selectedGradeForCustom = ref<string>('');

/** La classe sélectionnée dans la modale custom possède déjà un échéancier
 *  (coexistence normale : l'enregistrement fera un upsert/édition). */
const selectedHasCustom = computed(() =>
  !!selectedGradeForCustom.value && customGradeIds.value.has(normId(selectedGradeForCustom.value))
);

// Ordre d'imputation (hook extrait — évite de grossir ce fichier).
const imputation = useImputationOrder(currentCustomConfig.value.monthlyConfig?.paymentImputationOrder);
watch(() => currentCustomConfig.value.monthlyConfig?.paymentImputationOrder, (v) => {
  if (v) imputation.setOrder(v);
});
watch(imputation.order, (v) => {
  const mc = currentCustomConfig.value.monthlyConfig;
  if (mc && mc.paymentImputationOrder !== v) mc.paymentImputationOrder = v;
});


// Calculs pour la configuration personnalisée
const calculatedMonthlyAmount = computed(() => {
  if (!currentCustomConfig.value || currentCustomConfig.value.paymentType !== 'monthly') return 0;
  const config = currentCustomConfig.value.monthlyConfig;
  if (!config || config.numberOfMonths === 0) return 0;
  return Math.round(currentCustomConfig.value.totalAnnualAmount / config.numberOfMonths);
});

const totalInstallmentsAmount = computed(() => {
  if (!currentCustomConfig.value || currentCustomConfig.value.paymentType !== 'installments') return 0;
  const config = currentCustomConfig.value.installmentConfig;
  if (!config) return 0;
  return config.installments.reduce((sum, inst) => sum + (inst.amount || 0), 0);
});

const totalCustomScheduleAmount = computed(() => {
  if (!currentCustomConfig.value || currentCustomConfig.value.paymentType !== 'custom') return 0;
  const config = currentCustomConfig.value.customSchedule;
  if (!config) return 0;
  return config.schedules.reduce((sum, schedule) => sum + schedule.amount, 0);
});


/** Garde d'OUVERTURE générique : popup AVANT d'afficher le formulaire cible. */
async function guardOpen(openFn: () => void): Promise<void> {
  try {
    await openGuardedForm(openFn);
  } catch (err) {
    if (isNoSecretError(err)) {
      ElMessage.warning(mapAccountingError(err));
    }
  }
}

const openCustomConfigModal = () => {
  void guardOpen(() => {
  currentCustomConfig.value = {
    gradeId: 0,
    name: '',
    paymentType: 'monthly',
    totalAnnualAmount: 0,
    isDefault: false,
    monthlyConfig: {
      numberOfMonths: 10,
      startMonth: 9,
      monthlyAmount: 0,
      excludedMonths: [7, 8],
      paymentImputationOrder: DEFAULT_IMPUTATION_ORDER,
      paymentPriority: DEFAULT_IMPUTATION_PRIORITY
    },
    installmentConfig: {
      numberOfInstallments: 3,
      installments: [
        { name: 'Première Tranche', percentage: 40, dueMonth: 9, amount: 0 },
        { name: 'Deuxième Tranche', percentage: 30, dueMonth: 1, amount: 0 },
        { name: 'Troisième Tranche', percentage: 30, dueMonth: 4, amount: 0 }
      ]
    },
    customSchedule: {
      schedules: []
    }
  };
  selectedGradeForCustom.value = '';
  showCustomConfigModal.value = true;
  });
};

const updateMonthlyConfig = () => {
  if (currentCustomConfig.value.paymentType !== 'monthly') return;
  const config = currentCustomConfig.value.monthlyConfig!;
  config.monthlyAmount = calculatedMonthlyAmount.value;
};

const updateInstallmentAmounts = () => {
  if (currentCustomConfig.value.paymentType !== 'installments') return;
  const config = currentCustomConfig.value.installmentConfig!;
  const totalAmount = currentCustomConfig.value.totalAnnualAmount;
  
  config.installments.forEach(inst => {
    inst.amount = Math.round((totalAmount * inst.percentage) / 100);
  });
};

const addInstallment = () => {
  if (currentCustomConfig.value.paymentType !== 'installments') return;
  const config = currentCustomConfig.value.installmentConfig!;
  config.installments.push({
    name: `Tranche ${config.installments.length + 1}`,
    percentage: 0,
    dueMonth: 1,
    amount: 0,
    order: config.installments.length + 1
  });
  persistInstallmentOrder();
};

const removeInstallment = (index: number) => {
  if (currentCustomConfig.value.paymentType !== 'installments') return;
  const config = currentCustomConfig.value.installmentConfig!;
  config.installments.splice(index, 1);
  config.numberOfInstallments = config.installments.length;
  persistInstallmentOrder();
  updateInstallmentAmounts();
};

/** Réordonne les tranches (boutons ↑↓) — l'ordre du tableau est persistant. */
const moveInstallment = (index: number, dir: -1 | 1) => {
  const config = currentCustomConfig.value.installmentConfig;
  if (!config) return;
  const next = index + dir;
  if (next < 0 || next >= config.installments.length) return;
  const arr = config.installments;
  const [moved] = arr.splice(index, 1);
  arr.splice(next, 0, moved);
  persistInstallmentOrder();
};

/** Persiste l'ordre des tranches (champ `order` = position). */
const persistInstallmentOrder = () => {
  const config = currentCustomConfig.value.installmentConfig;
  if (!config) return;
  config.installments.forEach((inst, idx) => {
    (inst as { order?: number }).order = idx + 1;
  });
  config.numberOfInstallments = config.installments.length;
};

const addCustomSchedule = () => {
  if (currentCustomConfig.value.paymentType !== 'custom') return;
  const config = currentCustomConfig.value.customSchedule!;
  const today = new Date();
  const newSchedule: PaymentSchedule = {
    name: `Échéance ${config.schedules.length + 1}`,
    amount: 0,
    dueDate: today,
    order: config.schedules.length + 1,
    description: ''
  };
  config.schedules.push(newSchedule);
};

const removeCustomSchedule = (index: number) => {
  if (currentCustomConfig.value.paymentType !== 'custom') return;
  const config = currentCustomConfig.value.customSchedule!;
  config.schedules.splice(index, 1);
  // Réorganiser les ordres
  config.schedules.forEach((schedule, idx) => {
    schedule.order = idx + 1;
  });
};

/** Échéances triées par `order` (affichage + persistance). */
const sortedCustomSchedules = computed(() => {
  const list = currentCustomConfig.value.customSchedule?.schedules ?? [];
  return [...list].sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
});

/** Réordonne les échéances personnalisées (boutons ↑↓, persiste `order`). */
const moveCustomSchedule = (sortedIndex: number, dir: -1 | 1) => {
  const config = currentCustomConfig.value.customSchedule;
  if (!config) return;
  const sorted = sortedCustomSchedules.value;
  const next = sortedIndex + dir;
  if (next < 0 || next >= sorted.length) return;
  const cur = sorted[sortedIndex];
  const nxt = sorted[next];
  const tmp = Number(cur.order ?? 0);
  cur.order = Number(nxt.order ?? 0);
  nxt.order = tmp;
  config.schedules.sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
};



const handleCustomGradeChange = (gradeId: string) => {
  // Coexistence normale/custom : si un échéancier existe déjà pour la classe
  // en création, on pré-remplit le formulaire avec l'existante — l'enregistrement
  // fera un upsert systématique (jamais de modale Écraser/Éditer ; repli silencieux
  // overwrite:true si un vieux backend retourne encore ALREADY_CONFIGURED).
  if (!currentCustomConfig.value.id) {
    const existing = existingCustomForGrade(gradeId);
    if (existing) {
      const withDates = {
        ...existing,
        monthlyConfig: existing.monthlyConfig ? {
          ...existing.monthlyConfig,
          paymentImputationOrder: normalizeImputationOrder((existing.monthlyConfig as { paymentImputationOrder?: unknown }).paymentImputationOrder),
          paymentPriority: normalizePaymentPriority((existing.monthlyConfig as { paymentPriority?: unknown }).paymentPriority)
        } : existing.monthlyConfig,
        installmentConfig: existing.installmentConfig ? {
          ...existing.installmentConfig,
          installments: [...(existing.installmentConfig.installments ?? [])]
            .sort((a, b) => Number((a as { order?: number }).order ?? 0) - Number((b as { order?: number }).order ?? 0))
        } : existing.installmentConfig,
        customSchedule: existing.customSchedule ? {
          schedules: [...existing.customSchedule.schedules]
            .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
            .map((schedule) => ({
              ...schedule,
              dueDate: typeof schedule.dueDate === 'string' ? new Date(schedule.dueDate) : schedule.dueDate
            }))
        } : existing.customSchedule
      };
      currentCustomConfig.value = withDates;
      selectedGradeForCustom.value = String(gradeId);
      return;
    }
  }
  const config = paymentConfigs.value.find(p => String(p.classId) === String(gradeId));
  if (config) {
    currentCustomConfig.value.gradeId = Number(gradeId);
    currentCustomConfig.value.totalAnnualAmount = config.annualAmount;
    if (currentCustomConfig.value.paymentType === 'monthly') {
      updateMonthlyConfig();
    } else if (currentCustomConfig.value.paymentType === 'installments') {
      updateInstallmentAmounts();
    }
  }
};

watch(() => currentCustomConfig.value.paymentType, (newType) => {
  if (newType === 'monthly') {
    updateMonthlyConfig();
  } else if (newType === 'installments') {
    updateInstallmentAmounts();
  }
});

watch(() => currentCustomConfig.value.totalAnnualAmount, () => {
  if (currentCustomConfig.value.paymentType === 'monthly') {
    updateMonthlyConfig();
  } else if (currentCustomConfig.value.paymentType === 'installments') {
    updateInstallmentAmounts();
  }
});



const modalTitle = computed(() => 
  `Configuration des frais de scolarité et d'inscription - ${currentPaymentConfig.value.className}`
);

const openCreateModal = () => {
  void guardOpen(() => {
  if (paymentConfigs.value.length === 0) {
    ElMessage.warning("Aucune classe n'est disponible pour configuration");
    return;
  }

  // ANTI-DOUBLON : source de vérité = configuredNormal (DB), jamais prix==0
  // (une « structure sans prix » est légitime et copiable).
  const nonConfigured = paymentConfigs.value.find(c => !configuredNormal.value.has(String(c.classId)));
  currentPaymentConfig.value = nonConfigured ? { ...nonConfigured } : { ...paymentConfigs.value[0] };
  showModal.value = true;
  });
};

const editPaymentConfiguration = (config: PaymentConfig) => {
  void guardOpen(() => {
  currentPaymentConfig.value = { ...config };
  showModal.value = true;
  });
};



const savePaymentConfiguration = async () => {
  // Backend à écrasement systématique : sauvegarde directe, sans modale.
  // Payload hissé hors du try pour le repli silencieux (vieux backend
  // retournant encore ALREADY_CONFIGURED), comme saveCustomPaymentConfig.
  let configToSave: (PaymentConfigCreateInput & { id?: unknown; schoolYear?: string; overwrite?: boolean }) | null = null;
  try {
    isSaving.value = true;

    if (!currentPaymentConfig.value.classId) {
      ElMessage.error('Veuillez sélectionner une classe');
      return;
    }

    if (currentPaymentConfig.value.annualAmount <= 0) {
      ElMessage.error('Le montant des frais de scolarité doit être supérieur à 0');
      return;
    }

    if (currentPaymentConfig.value.allowScholarship &&
        (!currentPaymentConfig.value.scholarshipPercentages ||
         !Array.isArray(currentPaymentConfig.value.scholarshipPercentages) ||
         currentPaymentConfig.value.scholarshipPercentages.length === 0)) {
      ElMessage.error('Veuillez sélectionner au moins un pourcentage de bourse');
      return;
    }

    configToSave = {
      classId: String(currentPaymentConfig.value.classId),
      annualAmount: Number(currentPaymentConfig.value.annualAmount),
      inscriptionFee: Number(currentPaymentConfig.value.inscriptionFee),
      reInscriptionFee: Number(currentPaymentConfig.value.reInscriptionFee),
      allowScholarship: Boolean(currentPaymentConfig.value.allowScholarship),
      scholarshipPercentages: Array.isArray(currentPaymentConfig.value.scholarshipPercentages)
        ? currentPaymentConfig.value.scholarshipPercentages.map(Number)
        : [],
      scholarshipCriteria: String(currentPaymentConfig.value.scholarshipCriteria || ''),
      // Édition de sa propre ligne : id + année explicite pour que le backend
      // reconnaisse la mise à jour (jamais ALREADY_CONFIGURED sur soi-même).
      ...((currentPaymentConfig.value as { id?: unknown }).id != null
        ? { id: (currentPaymentConfig.value as { id?: unknown }).id as number }
        : {}),
      schoolYear: currentYear.value || undefined,
    };

    await guardAccountingWrite();
    try {
      await strictInvoke('payment:saveConfig', configToSave);
    } catch (ipcErr) {
      if (isNoSecretError(ipcErr)) {
        ElMessage.warning(mapAccountingError(ipcErr));
        throw ipcErr;
      }
      if (!isAccountingLockError(ipcErr)) throw ipcErr;
      await ensureUnlock({ force: true, fresh: true });
      await strictInvoke('payment:saveConfig', configToSave);
    }

    ElMessage.success('Configuration sauvegardée avec succès');
    await loadConfigurations();
    showModal.value = false;
  } catch (error) {
    // Backend à écrasement systématique : plus jamais ALREADY_CONFIGURED.
    // Repli silencieux (sans modale) pour un vieux backend qui retournerait
    // encore ce code : rejoue une fois avec overwrite:true, puis succès/erreur simple.
    if (isAlreadyConfiguredError(error)) {
      console.warn('[version-skew] vieux backend ALREADY → retry overwrite:true', error);
      try {
        await guardAccountingWrite();
        const overwritePayload = configToSave ? { ...configToSave, overwrite: true } : configToSave;
        try {
          await strictInvoke('payment:saveConfig', overwritePayload);
        } catch (ipcErr) {
          if (isNoSecretError(ipcErr)) {
            ElMessage.warning(mapAccountingError(ipcErr));
            throw ipcErr;
          }
          if (!isAccountingLockError(ipcErr)) throw ipcErr;
          await ensureUnlock({ force: true, fresh: true });
          await strictInvoke('payment:saveConfig', overwritePayload);
        }
        ElMessage.success('Configuration sauvegardée avec succès');
        await loadConfigurations();
        showModal.value = false;
      } catch (retryErr) {
        console.error('Erreur lors de la sauvegarde (repli silencieux):', retryErr);
        ElMessage.error(retryErr instanceof Error ? retryErr.message : 'Erreur lors de la sauvegarde');
      }
      return;
    }
    console.error('Erreur lors de la sauvegarde:', error);
    ElMessage.error(error instanceof Error ? error.message : 'Erreur lors de la sauvegarde');
  } finally {
    isSaving.value = false;
  }
};

const saveCustomPaymentConfig = async () => {
  // Payload sérialisé — hissé hors du try pour le repli silencieux overwrite
  // (vieux backend retournant encore ALREADY_CONFIGURED). Contrat inchangé : id? + schoolYear?.
  let configToSave: Record<string, unknown> | null = null;
  try {
    if (!currentCustomConfig.value.gradeId) {
      ElMessage.error('Veuillez sélectionner une classe');
      return;
    }

    if (!currentCustomConfig.value.name) {
      ElMessage.error('Veuillez entrer un nom pour cette configuration');
      return;
    }

    // Validation selon le type
    if (currentCustomConfig.value.paymentType === 'monthly') {
      const config = currentCustomConfig.value.monthlyConfig!;
      if (config.numberOfMonths <= 0) {
        ElMessage.error('Le nombre de mois doit être supérieur à 0');
        return;
      }
    } else if (currentCustomConfig.value.paymentType === 'installments') {
      const totalPercentage = currentCustomConfig.value.installmentConfig!.installments
        .reduce((sum, inst) => sum + inst.percentage, 0);
      if (totalPercentage !== 100) {
        ElMessage.error('La somme des pourcentages doit être égale à 100%');
        return;
      }
    } else if (currentCustomConfig.value.paymentType === 'custom') {
      const totalAmount = totalCustomScheduleAmount.value;
      if (Math.abs(totalAmount - currentCustomConfig.value.totalAnnualAmount) > 1) {
        ElMessage.error('La somme des échéances doit être égale au montant annuel');
        return;
      }
    }

    isSaving.value = true;

    // Normalise l'ordre avant persistance : tranches (position) + échéances (tri par order).
    persistInstallmentOrder();
    // Garantit monthlyConfig pour monthly/custom (vieilles lignes custom sans bloc
    // → sinon repli FIRST_FIRST silencieux au reçu). monthlyConfig manquant =
    // défaut explicite, jamais d'ordre fantôme.
    if (!currentCustomConfig.value.monthlyConfig && currentCustomConfig.value.paymentType !== 'installments') {
      currentCustomConfig.value.monthlyConfig = {
        numberOfMonths: 10,
        startMonth: 9,
        monthlyAmount: 0,
        excludedMonths: [7, 8],
        paymentImputationOrder: DEFAULT_IMPUTATION_ORDER,
        paymentPriority: DEFAULT_IMPUTATION_PRIORITY,
      };
    }
    if (currentCustomConfig.value.monthlyConfig) {
      currentCustomConfig.value.monthlyConfig.paymentImputationOrder = normalizeImputationOrder(
        currentCustomConfig.value.monthlyConfig.paymentImputationOrder,
      );
      currentCustomConfig.value.monthlyConfig.paymentPriority = normalizePaymentPriority(
        (currentCustomConfig.value.monthlyConfig as { paymentPriority?: unknown }).paymentPriority,
      );
    }
    if (currentCustomConfig.value.customSchedule) {
      currentCustomConfig.value.customSchedule.schedules.sort(
        (a, b) => Number(a.order ?? 0) - Number(b.order ?? 0),
      );
      currentCustomConfig.value.customSchedule.schedules.forEach((s, idx) => {
        s.order = idx + 1;
      });
    }
    
    // Nettoyer l'objet pour l'envoi via IPC
    // schoolYear explicite : l'upsert backend est cléé sur (gradeId, schoolYear canonique).
    configToSave = { ...serializeForIPC(currentCustomConfig.value), schoolYear: currentYear.value || undefined };

    await guardAccountingWrite();
    try {
      await strictInvoke('payment:saveCustomConfig', configToSave);
    } catch (ipcErr) {
      if (isNoSecretError(ipcErr)) {
        ElMessage.warning(mapAccountingError(ipcErr));
        throw ipcErr;
      }
      if (!isAccountingLockError(ipcErr)) throw ipcErr;
      await ensureUnlock({ force: true, fresh: true });
      await strictInvoke('payment:saveCustomConfig', configToSave);
    }

    ElMessage.success('Configuration personnalisée sauvegardée avec succès');
    showCustomConfigModal.value = false;
    await loadCustomConfigs();
  } catch (error) {
    // Upsert systématique : le backend ne bloque plus jamais sur ALREADY_CONFIGURED.
    // Repli silencieux (sans modale) pour un vieux backend qui retournerait encore
    // ce code : rejoue une fois avec overwrite:true, puis succès/erreur simple.
    if (isAlreadyConfiguredError(error)) {
      console.warn('[version-skew] vieux backend ALREADY → retry overwrite:true', error);
      try {
        await guardAccountingWrite();
        const overwritePayload = configToSave ? { ...configToSave, overwrite: true } : configToSave;
        try {
          await strictInvoke('payment:saveCustomConfig', overwritePayload);
        } catch (ipcErr) {
          if (isNoSecretError(ipcErr)) {
            ElMessage.warning(mapAccountingError(ipcErr));
            throw ipcErr;
          }
          if (!isAccountingLockError(ipcErr)) throw ipcErr;
          await ensureUnlock({ force: true, fresh: true });
          await strictInvoke('payment:saveCustomConfig', overwritePayload);
        }
        ElMessage.success('Configuration personnalisée sauvegardée avec succès');
        showCustomConfigModal.value = false;
        await loadCustomConfigs();
      } catch (retryErr) {
        console.error('Erreur lors de la sauvegarde (repli silencieux):', retryErr);
        ElMessage.error(retryErr instanceof Error ? retryErr.message : 'Erreur lors de la sauvegarde');
      }
      return;
    }
    console.error('Erreur lors de la sauvegarde:', error);
    ElMessage.error(error instanceof Error ? error.message : 'Erreur lors de la sauvegarde');
  } finally {
    isSaving.value = false;
  }
};


const loadCustomConfigs = async () => {
  try {
    // schoolYear explicite (année du login) : sans filtre, le backend renvoie
    // toutes les années → doublons inter-années dans le tableau.
    const data = await strictInvoke<CustomPaymentConfig[]>(
      'payment:getCustomConfigs', currentYear.value || undefined
    );
    customPaymentConfigs.value = Array.isArray(data) ? data : [];
  } catch (error) {
    console.error('Erreur lors du chargement des configurations personnalisées:', error);
  }
};

const editCustomConfig = async (config: CustomPaymentConfig) => {
  // Garde d'OUVERTURE « Modifier » : popup AVANT l'ouverture du dialogue.
  let opened = false;
  try {
    opened = await openGuardedForm(async () => undefined);
  } catch (err) {
    if (isNoSecretError(err)) {
      ElMessage.warning(mapAccountingError(err));
    }
    return;
  }
  if (!opened) return;
  // Convertir les dates strings en objets Date pour l'édition
  const configWithDates = {
    ...config,
    monthlyConfig: config.monthlyConfig ? {
      ...config.monthlyConfig,
      paymentImputationOrder: normalizeImputationOrder((config.monthlyConfig as { paymentImputationOrder?: unknown }).paymentImputationOrder),
      paymentPriority: normalizePaymentPriority((config.monthlyConfig as { paymentPriority?: unknown }).paymentPriority)
    } : config.monthlyConfig,
    installmentConfig: config.installmentConfig ? {
      ...config.installmentConfig,
      installments: [...(config.installmentConfig.installments ?? [])]
        .sort((a, b) => Number((a as { order?: number }).order ?? 0) - Number((b as { order?: number }).order ?? 0))
    } : config.installmentConfig,
    customSchedule: config.customSchedule ? {
      schedules: [...config.customSchedule.schedules]
        .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
        .map((schedule, idx) => ({
        ...schedule,
        order: idx + 1,
        dueDate: typeof schedule.dueDate === 'string' ? new Date(schedule.dueDate) : schedule.dueDate
      }))
    } : config.customSchedule
  };
  currentCustomConfig.value = configWithDates;
  selectedGradeForCustom.value = String(config.gradeId);
  showCustomConfigModal.value = true;
};

const deleteCustomConfig = async (config: CustomPaymentConfig) => {
  try {
    // Garde d'OUVERTURE AVANT la confirmation de suppression (double garde au submit conservée).
    let opened = false;
    try {
      opened = await openGuardedForm(async () => undefined);
    } catch (guardErr) {
      if (isNoSecretError(guardErr)) {
        ElMessage.warning(mapAccountingError(guardErr));
      }
      return;
    }
    if (!opened) return;
    await ElMessageBox.confirm(
      `Êtes-vous sûr de vouloir supprimer la configuration "${config.name}" ?`,
      'Confirmation',
      {
        confirmButtonText: 'Oui, supprimer',
        cancelButtonText: 'Annuler',
        type: 'warning',
      }
    );

    await guardAccountingWrite();
    try {
      await strictInvoke('payment:deleteCustomConfig', config.id);
    } catch (ipcErr) {
      if (isNoSecretError(ipcErr)) {
        ElMessage.warning(mapAccountingError(ipcErr));
        throw ipcErr;
      }
      if (!isAccountingLockError(ipcErr)) throw ipcErr;
      await ensureUnlock({ force: true, fresh: true });
      await strictInvoke('payment:deleteCustomConfig', config.id);
    }
    ElMessage.success('Configuration supprimée avec succès');
    await loadCustomConfigs();
  } catch (error) {
    if (error !== 'cancel') {
      console.error('Erreur lors de la suppression:', error);
      ElMessage.error(error instanceof Error ? error.message : 'Une erreur est survenue');
    }
  }
};

const loadConfigurations = async () => {
  isLoading.value = true;
  try {
    // Scopé année du menu (`payment:getConfigs` accepte { schoolYear }).
    const sy = yearStore.currentSchoolYear || undefined;
    const [gradesData, configsData] = await Promise.all([
      strictInvoke<Array<{ id: string; name: string }>>('grade:all'),
      strictInvoke<PaymentConfig[]>('payment:getConfigs', sy ? { schoolYear: sy } : undefined).catch(() => [] as PaymentConfig[]),
    ]);

    if (!gradesData || !gradesData.length) {
      throw new Error('Erreur lors du chargement des classes');
    }

    grades.value = gradesData;
    const configs = Array.isArray(configsData) ? configsData : [];
    configuredNormal.value = new Set(configs.map((c: PaymentConfig) => String(c.classId)));

    // buildPaymentConfigList PRÉSERVE id + schoolYear (cause racine overwrite=false
    // persistant : sans id, chaque ré-enregistrement bloquait ALREADY_CONFIGURED).
    paymentConfigs.value = buildPaymentConfigList(grades.value, configs);

  } catch (error) {
    console.error("Erreur lors du chargement:", error);
    ElMessage.error('Erreur lors du chargement des configurations');
  } finally {
    isLoading.value = false;
  }
};

// ---------------------------------------------------------------------------
// Copie de configuration TOUT PAR DÉFAUT (« Copier vers… »)
// Canal : payment:copyConfigWithoutPrices
// Payload : { sourceClassId, targetClassIds, overwrite, copyTranches, copyFeeItems,
//             resetPrices?, copyCustom? }
// Règles : prix + custom inclus par défaut ; « Réinitialiser les prix à 0 » est un
// opt-in explicite (décoché → prix conservés) ; « Inclure la config personnalisée »
// est cochée par défaut (ignorée par les vieux backends qui ne l'exposent pas).
// ---------------------------------------------------------------------------
const showCopyModal = ref(false);
const copySource = ref<PaymentConfig | null>(null);
const copyTargetIds = ref<string[]>([]);
const copyTranchesOpt = ref(true);
/** Rubriques & bourses → backend copyFeeItems (fee_items). Note : allowScholarship est
 * TOUJOURS copié par le backend dans la config cible (base upsert), même si copyFeeItems=false ;
 * la case unique évite de laisser croire que décocher "Bourses" les exclurait. */
const copyRubriques = ref(true);
/** Opt-in explicite (décoché par défaut) → backend resetPrices : coché = prix remis
 * à 0 sur les cibles ; décoché = prix conservés (copie TOUT). */
const copyResetPrices = ref(false);
/** Inclure la config personnalisée (échéancier) → backend copyCustom. Cochée par défaut ;
 * ignorée silencieusement par les vieux backends qui n'exposent pas ce champ. */
const copyIncludeCustom = ref(true);
const copyOverwrite = ref(false);
const isCopying = ref(false);

/** Cibles disponibles = tous les grades sauf la source. */
const copyTargetOptions = computed(() =>
  paymentConfigs.value.filter((c) => !copySource.value || String(c.classId) !== String(copySource.value.classId))
);

/** Résumé de la source (copie TOUT par défaut : prix conservés sauf opt-in reset). */
const copySourceSummary = computed(() => {
  const s = copySource.value;
  if (!s) return '';
  const parts: string[] = [];
  parts.push(s.allowScholarship
    ? `Bourses : Oui (${(s.scholarshipPercentages ?? []).join('%, ') || '—'}${(s.scholarshipPercentages?.length ? '%' : '')}) — toujours copiées`
    : 'Bourses : Non');
  parts.push(`Prix : ${copyResetPrices.value ? 'remis à 0 (opt-in)' : 'conservés (copiés)'}`);
  parts.push(`Tranches/échéancier : ${copyTranchesOpt.value ? 'copié' : 'ignoré'}`);
  parts.push(`Rubriques & bourses (fee_items) : ${copyRubriques.value ? 'copiées' : 'ignorées'}`);
  parts.push(`Config personnalisée : ${copyIncludeCustom.value ? 'incluse' : 'ignorée'}`);
  return parts.join(' — ');
});

/** Source vide = AUCUNE config en DB (aligné backend EMPTY_SOURCE : findOne null).
 * Ne jamais bloquer sur prix==0 — une "structure sans prix" (bourses/tranches/rubriques
 * avec montants 0) est légitime et doit pouvoir être copiée. */
const isCopySourceEmpty = computed(() => {
  const s = copySource.value;
  if (!s?.classId) return true;
  return !configuredNormal.value.has(String(s.classId));
});

/** Ouverture gardée : popup mot de passe AVANT d'afficher la modale de copie. */
const openCopyModal = (config: PaymentConfig) => {
  void guardOpen(() => {
    copySource.value = { ...config };
    copyTargetIds.value = [];
    copyTranchesOpt.value = true;
    copyRubriques.value = true;
    copyResetPrices.value = false;
    copyIncludeCustom.value = true;
    copyOverwrite.value = false;
    showCopyModal.value = true;
  });
};

function isAlreadyConfiguredError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /ALREADY_CONFIGURED/.test(msg);
}

function isEmptySourceError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /EMPTY_SOURCE/.test(msg);
}

const doCopyInvoke = async (payload: {
  sourceClassId: string;
  targetClassIds: string[];
  overwrite: boolean;
  copyTranches: boolean;
  copyFeeItems: boolean;
  resetPrices?: boolean;
  copyCustom?: boolean;
  schoolYear?: string;
}) => {
  try {
    return await strictInvoke('payment:copyConfigWithoutPrices', payload);
  } catch (ipcErr) {
    if (isNoSecretError(ipcErr)) {
      ElMessage.warning(mapAccountingError(ipcErr));
      throw ipcErr;
    }
    if (!isAccountingLockError(ipcErr)) throw ipcErr;
    await accountingGuard.ensureUnlock({ force: true, fresh: true });
    return await strictInvoke('payment:copyConfigWithoutPrices', payload);
  }
};

const submitCopyConfig = async () => {
  if (yearStore.isReadOnly) {
    ElMessage.error('Année clôturée — copie refusée (lecture seule).');
    return;
  }
  if (!copySource.value?.classId) {
    ElMessage.error('Aucune configuration source sélectionnée');
    return;
  }
  if (copyTargetIds.value.length === 0) {
    ElMessage.error('Veuillez sélectionner au moins une classe cible');
    return;
  }
  // La base (prix + bourses) est TOUJOURS copiée : aucun garde sur les cases
  // optionnelles (tranches / rubriques / custom) — tout décocher reste valide.
  if (isCopySourceEmpty.value) {
    ElMessage.error('Configuration source vide — rien à copier (EMPTY_SOURCE)');
    return;
  }

  try {
    await ElMessageBox.confirm(
      `Copier la configuration de « ${copySource.value.className} » vers ${copyTargetIds.value.length} classe(s) ?${copyResetPrices.value ? ' Les prix seront remis à 0 sur les cibles.' : ' Les prix seront conservés.'}${copyIncludeCustom.value ? ' Config personnalisée incluse.' : ''}`,
      'Confirmer la copie',
      { confirmButtonText: 'Copier', cancelButtonText: 'Annuler', type: 'warning' }
    );
  } catch {
    return;
  }

  // Mapping UI → backend : `copyTranches` = tranches/échéancier, `copyFeeItems` = rubriques
  // (fee_items). allowScholarship/bourses de la config sont TOUJOURS copiés par le
  // backend (upsert base), indépendamment de copyFeeItems — d'où la case unique fusionnée.
  // `resetPrices` (opt-in, défaut false) = remise à 0 ; `copyCustom` (défaut true) = échéancier.
  // schoolYear explicite (année du login) : sans elle le backend résout l'année
  // courante — divergent si l'utilisateur consulte une autre année.
  const payload = {
    sourceClassId: String(copySource.value.classId),
    targetClassIds: copyTargetIds.value.map(String),
    overwrite: copyOverwrite.value,
    copyTranches: copyTranchesOpt.value,
    copyFeeItems: copyRubriques.value,
    resetPrices: copyResetPrices.value,
    copyCustom: copyIncludeCustom.value,
    schoolYear: currentYear.value || undefined,
  };

  isCopying.value = true;
  const copySuccessLabel = copyResetPrices.value
    ? 'Configuration copiée (prix remis à 0)'
    : 'Configuration copiée (prix conservés)';
  try {
    await accountingGuard.ensureUnlock({ force: true, fresh: true });
    await doCopyInvoke(payload);
    ElMessage.success(copySuccessLabel);
    showCopyModal.value = false;
    await loadConfigurations();
  } catch (error) {
    if (isEmptySourceError(error)) {
      ElMessage.error('Configuration source vide — rien à copier (EMPTY_SOURCE)');
      return;
    }
    if (isAlreadyConfiguredError(error) && !copyOverwrite.value) {
      try {
        await ElMessageBox.confirm(
          'Certaines classes cibles sont déjà configurées (ALREADY_CONFIGURED). Cocher « écraser » et relancer ?',
          'Cibles déjà configurées',
          { confirmButtonText: 'Écraser et relancer', cancelButtonText: 'Annuler', type: 'warning' }
        );
        copyOverwrite.value = true;
        try {
          await accountingGuard.ensureUnlock({ force: true, fresh: true });
          await doCopyInvoke({ ...payload, overwrite: true });
          ElMessage.success(copySuccessLabel);
          showCopyModal.value = false;
          await loadConfigurations();
        } catch (retryErr) {
          console.error('Erreur lors de la copie (retry overwrite):', retryErr);
          ElMessage.error(retryErr instanceof Error ? retryErr.message : 'Erreur lors de la copie');
        }
      } catch {
        /* annulation : on garde la modale ouverte pour ajuster les cibles */
      }
      return;
    }
    console.error('Erreur lors de la copie:', error);
    ElMessage.error(error instanceof Error ? error.message : 'Erreur lors de la copie');
  } finally {
    isCopying.value = false;
  }
};

onMounted(async () => {
  await loadConfigurations();
  await loadCustomConfigs();
});
</script>

<template>
  <div class="payment-config-container">
    <el-tabs
        type="card"
        v-model="activeTab"
      >
        <el-tab-pane label="Frais de scolarité et d'inscription" name="fees">
          <div class="title">
            <el-button type="primary" @click="openCreateModal" class="create-btn">Configurer les Frais</el-button>
          </div>
          <mensuality-config-table :configs="paymentConfigs" :custom-configs="customPaymentConfigs" @openUpdateForm="editPaymentConfiguration" @openCopyForm="openCopyModal" />
        </el-tab-pane>
        <el-tab-pane label="Configuration Personnalisée" name="custom-config">
          <div class="title">
            <el-button type="primary" @click="openCustomConfigModal" class="create-btn">
              <el-icon><Setting /></el-icon>
              Nouvelle Configuration d'Échéances
            </el-button>
          </div>
          <div class="config-list">
            <el-table :data="dedupedCustom" stripe :max-height="'60vh'">
              <el-table-column prop="name" label="Nom de la Configuration" />
              <el-table-column label="Classe">
                <template #default="{ row }">
                  {{ paymentConfigs.find(p => String(Number(p.classId)) === String(Number(row.gradeId)))?.className || '-' }}
                </template>
              </el-table-column>
              <el-table-column label="Intégrité" width="170">
                <template #default="{ row }">
                  <el-tag
                    v-if="mergedKeys.has(customKey(row.gradeId, row.schoolYear ?? currentYear))"
                    type="warning"
                    size="small"
                  >
                    Doublon fusionné
                  </el-tag>
                  <el-tag v-else type="success" size="small">Unique</el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="paymentType" label="Type">
                <template #default="{ row }">
                  <el-tag :type="row.paymentType === 'monthly' ? 'success' : row.paymentType === 'installments' ? 'warning' : 'info'">
                    {{ row.paymentType === 'monthly' ? 'Mensualités' : row.paymentType === 'installments' ? 'Tranches' : 'Personnalisé' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="Montant Annuel">
                <template #default="{ row }">
                  <currency-display :amount="row.totalAnnualAmount" />
                </template>
              </el-table-column>
              <el-table-column label="Actions" width="200">
                <template #default="{ row }">
                  <el-button type="primary" size="small" @click="editCustomConfig(row)">Modifier</el-button>
                  <el-button type="danger" size="small" @click="deleteCustomConfig(row)">Supprimer</el-button>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </el-tab-pane>
      </el-tabs>

      <!-- Modal de Configuration Personnalisée des Échéances -->
      <el-dialog
        v-model="showCustomConfigModal"
        :title="currentCustomConfig.id ? 'Modifier la Configuration' : 'Nouvelle Configuration d\'Échéances'"
        width="800px"
        destroy-on-close
      >
        <el-form :model="currentCustomConfig" label-position="top">
          <el-row :gutter="20">
            <el-col :span="12">
              <el-form-item label="Nom de la configuration" required>
                <el-input
                  v-model="currentCustomConfig.name"
                  placeholder="Ex: Paiement Mensuel Standard"
                />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="Classe" required>
                <el-select
                  v-model="selectedGradeForCustom"
                  placeholder="Sélectionnez une classe"
                  @change="handleCustomGradeChange"
                  class="full-width"
                >
                  <!-- Coexistence normale/custom : choix libre, jamais de :disabled lié
                    au normal. Simple tag d'info si un échéancier existe déjà
                    (l'enregistrement fera un upsert/édition). -->
                  <el-option
                    v-for="config in paymentConfigs"
                    :key="config.classId"
                    :label="!currentCustomConfig.id && customGradeIds.has(normId(config.classId)) ? `${config.className} (Échéancier existant — mise à jour)` : config.className"
                    :value="config.classId"
                  />
                </el-select>
                <el-alert
                  v-if="!currentCustomConfig.id && selectedHasCustom"
                  type="info"
                  :closable="false"
                  show-icon
                  style="margin-top: 8px"
                  title="Un échéancier existe déjà pour cette classe — l'enregistrement mettra à jour l'existante (normal + custom coexistent)."
                />
              </el-form-item>
            </el-col>
          </el-row>

          <el-form-item label="Type de paiement">
            <el-radio-group v-model="currentCustomConfig.paymentType">
              <el-radio-button value="monthly">
                <el-icon><Calendar /></el-icon> Mensualités
              </el-radio-button>
              <el-radio-button value="installments">
                <el-icon><Money /></el-icon> Tranches
              </el-radio-button>
              <el-radio-button value="custom">
                <el-icon><Setting /></el-icon> Personnalisé
              </el-radio-button>
            </el-radio-group>
          </el-form-item>

          <el-form-item label="Montant Annuel Total">
            <currency-display :amount="currentCustomConfig.totalAnnualAmount" />
          </el-form-item>

          <!-- Configuration Mensualités -->
          <template v-if="currentCustomConfig.paymentType === 'monthly'">
            <el-divider>Configuration des Mensualités</el-divider>
            <el-row :gutter="20">
              <el-col :span="8">
                <el-form-item label="Nombre de mois">
                  <el-input-number
                    v-model="currentCustomConfig.monthlyConfig!.numberOfMonths"
                    :min="1"
                    :max="12"
                    @change="updateMonthlyConfig"
                  />
                </el-form-item>
              </el-col>
              <el-col :span="8">
                <el-form-item label="Mois de début">
                  <el-select v-model="currentCustomConfig.monthlyConfig!.startMonth" class="full-width">
                    <el-option
                      v-for="(month, index) in monthNames"
                      :key="index"
                      :label="month"
                      :value="index + 1"
                    />
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col :span="8">
                <el-form-item label="Montant mensuel">
                  <currency-display :amount="calculatedMonthlyAmount" />
                </el-form-item>
              </el-col>
            </el-row>
            <el-form-item label="Mois exclus (vacances, etc.)">
              <el-select
                v-model="currentCustomConfig.monthlyConfig!.excludedMonths"
                multiple
                placeholder="Sélectionnez les mois exclus"
                class="full-width"
              >
                <el-option
                  v-for="(month, index) in monthNames"
                  :key="index"
                  :label="month"
                  :value="index + 1"
                />
              </el-select>
            </el-form-item>
          </template>

          <!-- Ordre + priorité d'imputation : mensuel ET personnalisé.
            Le reçu affiche toujours la grille mensuelle quel que soit le type,
            donc une config « Custom seul » sans ordre retombait en FIRST_FIRST
            silencieux (bug reçu Oct→Juin au lieu de Juin, Oct→Mai). -->
          <template v-if="currentCustomConfig.paymentType === 'monthly' || currentCustomConfig.paymentType === 'custom'">
            <el-form-item label="Ordre d'imputation des paiements (reflété sur reçu)">
              <el-select v-model="currentCustomConfig.monthlyConfig!.paymentImputationOrder" class="full-width">
                <el-option
                  v-for="opt in imputation.options"
                  :key="opt.value"
                  :label="opt.label"
                  :value="opt.value"
                />
              </el-select>
              <div class="form-hint">Preview : {{ imputation.previewText }}</div>
            </el-form-item>
            <el-form-item label="Priorité d'imputation (Inscription → Scolarité → Tranches)">
              <el-select v-model="currentCustomConfig.monthlyConfig!.paymentPriority" class="full-width">
                <el-option
                  v-for="opt in IMPUTATION_PRIORITY_OPTIONS"
                  :key="opt.value"
                  :label="opt.label"
                  :value="opt.value"
                />
              </el-select>
              <div class="form-hint">Stocké en monthlyConfig — appliqué au reçu et à la ventilation.</div>
            </el-form-item>
          </template>

          <!-- Configuration Tranches -->
          <template v-if="currentCustomConfig.paymentType === 'installments'">
            <el-divider>Configuration des Tranches (ordre persistant ↑↓)</el-divider>
            <div v-for="(installment, index) in currentCustomConfig.installmentConfig!.installments" :key="installment.name + '-' + index" class="installment-item">
              <el-row :gutter="10" align="middle">
                <el-col :span="5">
                  <el-input
                    v-model="installment.name"
                    placeholder="Nom de la tranche"
                  />
                </el-col>
                <el-col :span="4">
                  <el-input-number
                    v-model="installment.percentage"
                    :min="0"
                    :max="100"
                    @change="updateInstallmentAmounts"
                  >
                    <template #suffix>%</template>
                  </el-input-number>
                </el-col>
                <el-col :span="5">
                  <el-select v-model="installment.dueMonth" placeholder="Mois d'échéance" class="full-width">
                    <el-option
                      v-for="(month, idx) in monthNames"
                      :key="idx"
                      :label="month"
                      :value="idx + 1"
                    />
                  </el-select>
                </el-col>
                <el-col :span="4">
                  <currency-display :amount="installment.amount || 0" />
                </el-col>
                <el-col :span="6">
                  <el-button-group>
                    <el-button size="small" :disabled="index === 0" @click="moveInstallment(index, -1)" aria-label="Monter">↑</el-button>
                    <el-button size="small" :disabled="index === currentCustomConfig.installmentConfig!.installments.length - 1" @click="moveInstallment(index, 1)" aria-label="Descendre">↓</el-button>
                    <el-button
                      type="danger"
                      size="small"
                      circle
                      @click="removeInstallment(index)"
                      :disabled="currentCustomConfig.installmentConfig!.installments.length <= 1"
                      aria-label="Supprimer"
                    >
                      <el-icon><Delete /></el-icon>
                    </el-button>
                  </el-button-group>
                </el-col>
              </el-row>
            </div>
            <el-button type="primary" plain @click="addInstallment">
              <el-icon><Plus /></el-icon> Ajouter une tranche
            </el-button>
            <el-alert
              v-if="totalInstallmentsAmount !== currentCustomConfig.totalAnnualAmount"
              type="warning"
              :closable="false"
              show-icon
              style="margin-top: 10px"
            >
              Total des tranches: <currency-display :amount="totalInstallmentsAmount" /> 
              (Différence: <currency-display :amount="currentCustomConfig.totalAnnualAmount - totalInstallmentsAmount" />)
            </el-alert>
          </template>

          <!-- Configuration Personnalisée -->
          <template v-if="currentCustomConfig.paymentType === 'custom'">
            <el-divider>Configuration Personnalisée des Échéances (triées par ordre)</el-divider>
            <div v-for="(schedule, sortedIdx) in sortedCustomSchedules" :key="schedule.order ?? sortedIdx" class="custom-schedule-item">
              <el-row :gutter="10" align="middle">
                <el-col :span="5">
                  <el-input
                    v-model="schedule.name"
                    placeholder="Nom de l'échéance"
                  />
                </el-col>
                <el-col :span="5">
                  <el-date-picker
                    v-model="schedule.dueDate"
                    type="date"
                    placeholder="Date d'échéance"
                    format="DD/MM/YYYY"
                    class="full-width"
                  />
                </el-col>
                <el-col :span="5">
                  <el-input-number
                    v-model="schedule.amount"
                    :min="0"
                    :step="1000"
                    class="full-width"
                  >
                    <template #suffix>{{ currency }}</template>
                  </el-input-number>
                </el-col>
                <el-col :span="3">
                  <el-input
                    v-model="schedule.description"
                    placeholder="Description"
                  />
                </el-col>
                <el-col :span="6">
                  <el-button-group>
                    <el-button size="small" :disabled="sortedIdx === 0" @click="moveCustomSchedule(sortedIdx, -1)" aria-label="Monter">↑</el-button>
                    <el-button size="small" :disabled="sortedIdx === sortedCustomSchedules.length - 1" @click="moveCustomSchedule(sortedIdx, 1)" aria-label="Descendre">↓</el-button>
                    <el-button
                      type="danger"
                      size="small"
                      circle
                      @click="removeCustomSchedule((schedule.order ?? sortedIdx + 1) - 1)"
                      aria-label="Supprimer"
                    >
                      <el-icon><Delete /></el-icon>
                    </el-button>
                  </el-button-group>
                </el-col>
              </el-row>
            </div>
            <el-button type="primary" plain @click="addCustomSchedule">
              <el-icon><Plus /></el-icon> Ajouter une échéance
            </el-button>
            <el-alert
              v-if="totalCustomScheduleAmount !== currentCustomConfig.totalAnnualAmount"
              type="warning"
              :closable="false"
              show-icon
              style="margin-top: 10px"
            >
              Total des échéances: <currency-display :amount="totalCustomScheduleAmount" />
              (Différence: <currency-display :amount="currentCustomConfig.totalAnnualAmount - totalCustomScheduleAmount" />)
            </el-alert>
          </template>

          <el-form-item label="Configuration par défaut" style="margin-top: 20px">
            <el-switch
              v-model="currentCustomConfig.isDefault"
              active-text="Oui"
              inactive-text="Non"
            />
            <div class="form-hint">Si activé, cette configuration sera utilisée par défaut pour les nouveaux étudiants</div>
          </el-form-item>
        </el-form>

        <template #footer>
          <el-button @click="showCustomConfigModal = false">Annuler</el-button>
          <el-button type="primary" @click="saveCustomPaymentConfig" :loading="isSaving">
            {{ currentCustomConfig.id ? 'Modifier' : 'Enregistrer' }}
          </el-button>
        </template>
      </el-dialog>


      <el-dialog 
        v-model="showModal" 
        :title="modalTitle" 
        width="500px"
        destroy-on-close
      >
        <el-form 
          ref="formRef"
          :model="currentPaymentConfig"
          label-position="top"
        >
          <el-form-item label="Classe">
            <el-input 
              v-model="currentPaymentConfig.className" 
              disabled
            />
          </el-form-item>

          <el-form-item label="Frais de Scolarité Annuels">
            <el-input-number
              v-model="currentPaymentConfig.annualAmount"
              :min="0"
              :step="5000"
              class="full-width"
              controls-position="right"
            >
              <template #suffix>{{ currency }}</template>
            </el-input-number>
          </el-form-item>

          <el-divider>Frais d'inscription et de ré-inscription</el-divider>

          <el-form-item label="Frais d'inscription">
            <el-input-number
              v-model="currentPaymentConfig.inscriptionFee"
              :min="0"
              :step="5000"
              class="full-width"
              controls-position="right"
            >
              <template #suffix>{{ currency }}</template>
            </el-input-number>
          </el-form-item>

          <el-form-item label="Frais de ré-inscription">
            <el-input-number
              v-model="currentPaymentConfig.reInscriptionFee"
              :min="0"
              :step="5000"
              class="full-width"
              controls-position="right"
            >
              <template #suffix>{{ currency }}</template>
            </el-input-number>
          </el-form-item>

          <el-divider>Configuration des bourses</el-divider>

          <el-form-item label="Autoriser les bourses">
            <el-switch
              v-model="currentPaymentConfig.allowScholarship"
              active-text="Oui"
              inactive-text="Non"
            />
          </el-form-item>

          <template v-if="currentPaymentConfig.allowScholarship">
            <el-form-item label="Pourcentages de bourse disponibles">
              <el-select
                v-model="currentPaymentConfig.scholarshipPercentages"
                multiple
                class="full-width"
                placeholder="Sélectionnez les pourcentages"
              >
                <el-option
                  v-for="percent in [25, 50, 75, 100]"
                  :key="percent"
                  :label="`${percent}%`"
                  :value="percent"
                />
              </el-select>
            </el-form-item>

            <el-form-item label="Critères d'éligibilité">
              <el-input
                v-model="currentPaymentConfig.scholarshipCriteria"
                type="textarea"
                :rows="3"
                placeholder="Décrivez les critères d'éligibilité pour les bourses"
              />
            </el-form-item>
          </template>
        </el-form>

        <template #footer>
          <el-button @click="showModal = false">Annuler</el-button>
          <el-button 
            type="primary" 
            @click="savePaymentConfiguration"
            :loading="isSaving"
          >
            Enregistrer
          </el-button>
        </template>
      </el-dialog>

      <!-- Modale « Copier vers… » : copie TOUT par défaut (prix conservés sauf opt-in) -->
      <el-dialog
        v-model="showCopyModal"
        title="Copier la configuration vers…"
        width="560px"
        destroy-on-close
      >
        <el-form label-position="top">
          <el-form-item label="Source (lecture seule)">
            <el-input :value="copySource?.className ?? ''" disabled />
            <div class="form-hint">{{ copySourceSummary }}</div>
            <div class="form-hint" v-if="yearStore.currentSchoolYear">Année : {{ yearStore.currentSchoolYear }}</div>
          </el-form-item>

          <el-form-item label="Classes cibles" required>
            <el-select
              v-model="copyTargetIds"
              multiple
              collapse-tags
              collapse-tags-tooltip
              placeholder="Sélectionnez les classes cibles"
              class="full-width"
            >
              <el-option
                v-for="c in copyTargetOptions"
                :key="c.classId"
                :label="c.className"
                :value="String(c.classId)"
              />
            </el-select>
          </el-form-item>

          <el-form-item label="Éléments à copier">
            <el-checkbox v-model="copyTranchesOpt" label="Tranches" border>Tranches</el-checkbox>
            <el-checkbox v-model="copyRubriques" label="Rubriques & bourses" border>Rubriques &amp; bourses</el-checkbox>
            <el-checkbox v-model="copyIncludeCustom" label="Config personnalisée" border>Inclure la config personnalisée</el-checkbox>
          </el-form-item>
          <div class="form-hint">Bourses (allowScholarship) toujours copiées par le backend — la case « Rubriques &amp; bourses » pilote les fee_items (copyFeeItems). Prix copiés par défaut ; config personnalisée (échéancier) incluse par défaut.</div>

          <el-form-item style="margin-top: 12px">
            <el-checkbox v-model="copyResetPrices">Réinitialiser les prix à 0</el-checkbox>
          </el-form-item>

          <el-alert
            v-if="copyResetPrices"
            type="warning"
            :closable="false"
            show-icon
            title="Aperçu : les prix seront remis à 0 sur les classes cibles (opt-in)."
          />
          <el-alert
            v-else
            type="info"
            :closable="false"
            show-icon
            title="Aperçu : prix, bourses, tranches, rubriques et config personnalisée copiés vers les cibles."
          />

          <el-form-item style="margin-top: 12px">
            <el-checkbox v-model="copyOverwrite">Écraser si la cible est déjà configurée</el-checkbox>
          </el-form-item>
        </el-form>

        <template #footer>
          <el-button @click="showCopyModal = false">Annuler</el-button>
          <el-button type="primary" @click="submitCopyConfig" :loading="isCopying">
            Copier
          </el-button>
        </template>
      </el-dialog>

  </div>
</template>


<style scoped>

:deep(.el-tabs__item.is-top) {
  color: white;
  background-color: var(--el-color-primary);
}

:deep(.el-tabs__item.is-active) {
  color: orange;
  background-color: var(--el-color-primary);
}
.payment-config-container {
  padding: 1.5rem;
  /* FIX GLOBAL SCROLL : page scrollable (hauteur viewport - header). */
  height: calc(100vh - 70px);
  overflow-y: auto;
  box-sizing: border-box;
  background: var(--app-page-bg-color, #f5f5f5);
}

.title{
  width: 100%;
  display: flex;
  justify-content: center;
}

.create-btn {
  width: 100%;
  max-width: 28rem;
  margin: 0 auto;
}

.config-table {
  width: 100%;
}

.config-list {
  padding: 1.5rem 0;
}

.full-width {
  width: 100%;
}

:deep(.el-input-number) {
  width: 100%;
}

.installment-item,
.custom-schedule-item {
  padding: 0.75rem;
  background: #f5f7fa;
  border-radius: 8px;
  margin-bottom: 0.75rem;
}

.installment-item:hover,
.custom-schedule-item:hover {
  background: #ebeef5;
}

.error-text {
  color: var(--el-color-error);
  font-weight: bold;
}

.form-hint {
  margin-top: 5px;
  font-size: 12px;
  color: #909399;
  line-height: 1.4;
}

/* Tous les el-dialog (500-800px) : corps scrollable, print intact. */
:deep(.el-dialog__body) {
  max-height: 70vh;
  overflow-y: auto;
}

/* Tables longues : scroll interne. */
:deep(.el-table__body-wrapper) {
  max-height: 60vh;
}
</style>
