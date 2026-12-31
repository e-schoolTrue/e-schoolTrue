<template>
  <el-dialog
    v-model="dialogVisible"
    :title="'Historique des paiements - ' + student?.firstname + ' ' + student?.lastname"
    width="700px"
    @close="handleClose"
  >
    <div class="payment-history">
      <div class="summary-cards">
        <el-row :gutter="20">
          <el-col :span="8">
            <el-card shadow="hover">
              <div class="summary-item">
                <div class="label">Total payé</div>
                <div class="value success">
                  <currency-display :amount="totalPaid" />
                </div>
              </div>
            </el-card>
          </el-col>
          
          <el-col :span="8">
            <el-card shadow="hover">
              <div class="summary-item">
                <div class="label">Montant annuel</div>
                <div class="value">
                  <currency-display :amount="adjustedAnnualAmount" />
                </div>
              </div>
            </el-card>
          </el-col>
          
          <el-col :span="8">
            <el-card shadow="hover">
              <div class="summary-item">
                <div class="label">Reste à payer</div>
                <div class="value warning">
                  <currency-display :amount="remainingAmount" />
                </div>
              </div>
            </el-card>
          </el-col>
        </el-row>
      </div>

      <div class="table-actions" style="margin-bottom: 15px;">
        <el-button type="success" @click="exportToExcel">
          <el-icon><Download /></el-icon>
          Exporter Excel
        </el-button>
      </div>

      <el-table
        :data="paymentData"
        border
        stripe
        style="width: 100%"
      >
        <el-table-column
          label="Date"
          prop="created_at"
          width="120"
        >
          <template #default="{ row }">
            {{ formatDate(row.created_at || row.createdAt) }}
          </template>
        </el-table-column>

        <el-table-column
          label="Type"
          prop="type"
          width="150"
        >
          <template #default="{ row }">
            <el-tag :type="getPaymentTypeColor(row.type)">
              {{ formatPaymentType(row.type) }}
            </el-tag>
          </template>
        </el-table-column>

        <el-table-column
          label="Montant"
          width="200"
        >
          <template #default="{ row }">
            <div class="payment-amount">
              <currency-display :amount="row.amount" />
              <template v-if="row.scholarshipPercentage > 0">
                <el-tooltip
                  effect="dark"
                  placement="top"
                >
                  <template #content>
                    <div>
                      <p>Bourse appliquée: {{ row.scholarshipPercentage }}%</p>
                      <p>Réduction: <currency-display :amount="row.scholarshipAmount" /></p>
                    </div>
                  </template>
                  <el-tag size="small" type="success">
                    Bourse {{ row.scholarshipPercentage }}%
                  </el-tag>
                </el-tooltip>
              </template>
            </div>
          </template>
        </el-table-column>

        <el-table-column
          label="Mode"
          prop="paymentMethod"
          width="120"
        >
          <template #default="{ row }">
            {{ formatPaymentMethod(row.paymentMethod) }}
          </template>
        </el-table-column>

        <el-table-column
          label="Actions"
          width="210"
          fixed="right"
          align="center"
        >
          <template #default="{ row }">
            <el-button
              type="primary"
              circle
              size="small"
              :icon="Printer"
              title="Imprimer"
              @click="printReceipt(row)"
            />
            <el-button
              type="warning"
              circle
              size="small"
              :icon="Edit"
              title="Modifier"
              @click="editPayment(row)"
            />
            <el-button
              type="danger"
              circle
              size="small"
              :icon="Delete"
              title="Annuler"
              @click="cancelPayment(row)"
            />
            <el-button
              type="success"
              circle
              size="small"
              :icon="Refresh"
              title="Restaurer (lève l'annulation)"
              @click="restorePayment(row)"
            />
          </template>
        </el-table-column>
      </el-table>
    </div>
    <!-- MODIFIER UI : dialogue réutilisé en mode édition (props.payment → channel payment:update). -->
    <payment-dialog
      v-model:visible="editDialogVisible"
      :student="props.student"
      :config="null"
      :payment="selectedPayment"
      @payment-added="handlePaymentEdited"
    />
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Printer, Download, Edit, Delete, Refresh } from '@element-plus/icons-vue';
import * as XLSX from 'xlsx';
import CurrencyDisplay from '@/components/common/CurrencyDisplay.vue';
import { useCurrency } from '@/composables/useCurrency.ts';
import PaymentDialog from '@/components/payment/PaymentDialog.vue';
import { ensureUnlock, isAccountingLockError, isNoSecretError, mapAccountingError, openGuardedForm } from '@/composables/useAccountingGuard';
import { strictInvoke } from '@/utils/ipc';
import { useRouter } from 'vue-router';
import { useYearStore } from '@/stores/yearStore';

const router = useRouter();

function uuidv4(): string {
  const c = window.crypto as unknown as { randomUUID?: () => string };
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

interface Props {
  visible: boolean;
  student: any;
}

const props = defineProps<Props>();
const emit = defineEmits(['update:visible']);

const dialogVisible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value)
});

const paymentData = ref([]);
const totalPaid = ref(0);
const annualAmount = ref(0);
const remainingAmount = ref(0);
const adjustedAnnualAmount = ref(0);

const { currency } = useCurrency();

const formatDate = (date: string | Date | undefined): string => {
  if (!date) return 'N/A';
  try {
    const dateObj = typeof date === 'string' ? new Date(date) : date;
    if (isNaN(dateObj.getTime())) return 'N/A';
    return dateObj.toLocaleDateString('fr-FR');
  } catch (error) {
    console.error('Erreur de formatage de date:', date, error);
    return 'N/A';
  }
};

const getPaymentTypeColor = (type: string): string => {
  const colors: Record<string, string> = {
    tuition: 'primary',
    inscription: 'success',
    uniform: 'warning',
    transport: 'info',
    cafeteria: 'danger'
  };
  return colors[type] || 'default';
};

const formatPaymentType = (type: string): string => {
  const types: Record<string, string> = {
    tuition: 'Frais de scolarité',
    inscription: 'Inscription',
    uniform: 'Uniforme',
    transport: 'Transport',
    cafeteria: 'Cantine'
  };
  return types[type] || type;
};

const formatPaymentMethod = (method: string): string => {
  const methods: Record<string, string> = {
    cash: 'Espèces',
    check: 'Chèque',
    transfer: 'Virement',
    mobile_money: 'Mobile Money'
  };
  return methods[method] || method;
};

const handleClose = () => {
  dialogVisible.value = false;
  emit('update:visible', false);
};

const loadPayments = async () => {
  try {
    if (!props.student?.id) return;
    
    // Scopé année du menu (`payment:getByStudent` accepte { studentId, schoolYear }).
    let sy: string | undefined;
    try { sy = useYearStore().currentSchoolYear || undefined; } catch { sy = undefined; }
    const arg = sy ? { studentId: props.student.id, schoolYear: sy } : props.student.id;
    const result = await window.ipcRenderer.invoke('payment:getByStudent', arg);

    if (!result.success) {
      ElMessage.warning('Aucun paiement trouvé pour cet étudiant');
      paymentData.value = [];
      totalPaid.value = 0;
      annualAmount.value = 0;
      adjustedAnnualAmount.value = 0;
      remainingAmount.value = 0;
      return;
    }

    // Utiliser les bonnes propriétés du backend
    const { 
      payments, 
      tuitionFeeDue,
      inscriptionFeeDue,
      totalDue,
      totalPaid: totalPaidFromServer,
      totalRemaining 
    } = result.data;

    // Calculer le montant annuel total (frais de scolarité + frais d'inscription)
    annualAmount.value = Number(tuitionFeeDue || 0) + Number(inscriptionFeeDue || 0);
    adjustedAnnualAmount.value = Number(totalDue || 0);
    totalPaid.value = Number(totalPaidFromServer || 0);
    remainingAmount.value = Number(totalRemaining || 0);

    if (!payments || payments.length === 0) {
      ElMessage.info('Aucun paiement enregistré pour cet étudiant');
      paymentData.value = [];
    } else {
      // Mapper les paiements avec les bonnes propriétés
      paymentData.value = payments.map((p: any) => ({
        ...p,
        created_at: p.created_at || p.createdAt,
        createdAt: p.created_at || p.createdAt // Compatibilité
      }));
    }
    
  } catch (error) {
    console.error('Erreur lors du chargement des paiements:', error);
    ElMessage.error('Erreur lors du chargement des paiements');
  }
};

const exportToExcel = () => {
  try {
    // Préparer les données pour l'export
    const exportData = paymentData.value.map((payment: any) => ({
      'Date': formatDate(payment.created_at || payment.createdAt),
      'Type': formatPaymentType(payment.paymentType), 
      'Montant': payment.amount,
      'Mode de paiement': formatPaymentMethod(payment.paymentMethod),
      'Référence': payment.reference || '',
      'Élève': `${props.student.firstname} ${props.student.lastname}`,
      'Matricule': props.student.matricule,
      'Classe': props.student.grade?.name || 'N/A'
    }));

    // Créer un workbook et une worksheet
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(exportData); 

    // Ajouter la worksheet au workbook
    XLSX.utils.book_append_sheet(wb, ws, 'Paiements');

    // Générer le nom du fichier
    const fileName = `paiements_${props.student.firstname}_${props.student.lastname}_${new Date().toISOString().split('T')[0]}.xlsx`;

    // Sauvegarder le fichier
    XLSX.writeFile(wb, fileName);

    ElMessage.success('Export Excel réussi');
  } catch (error) {
    console.error('Erreur lors de l\'export:', error);
    ElMessage.error('Erreur lors de l\'export Excel');
  }
};

const printReceipt = async (payment: any) => {
  try {
    if (!payment) {
      ElMessage.warning('Aucun paiement à imprimer');
      return;
    }

    const schoolInfo = await window.ipcRenderer.invoke('school:get');
    
    if (!schoolInfo?.success) {
      throw new Error('Impossible de récupérer les informations de l\'école');
    }

    const studentName = `${props.student.firstname} ${props.student.lastname}`;

    // Créer un élément temporaire pour contenir le reçu
    const receiptElement = document.createElement('div');
    receiptElement.innerHTML = `
      <div class="receipt-container" style="padding: 20px; font-family: Arial, sans-serif; max-width: 800px; margin: 0 auto;">
        <div style="text-align: center; margin-bottom: 20px;">
          ${schoolInfo?.data?.logo ? `<img src="${schoolInfo.data.logo.path || ''}" style="max-height: 100px; margin-bottom: 10px;">` : ''}
          <h2>${schoolInfo?.data?.name || 'École'}</h2>
          <h3>Reçu de Paiement N°${payment.id}</h3>
          <p style="margin: 5px 0;">Date: ${formatDate(payment.created_at || payment.createdAt)}</p>
        </div>
        
        <div style="margin-bottom: 20px; border-bottom: 1px solid #eee; padding-bottom: 10px;">
          <table style="width: b100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 5px;"><strong>Élève:</strong></td>
              <td style="padding: 5px;">${studentName}</td>
            </tr>
            <tr>
              <td style="padding: 5px;"><strong>Matricule:</strong></td>
              <td style="padding: 5px;">${props.student.matricule}</td>
            </tr>
            <tr>
              <td style="padding: 5px;"><strong>Classe:</strong></td>
              <td style="padding: 5px;">${props.student.grade?.name || 'N/A'}</td>
            </tr>
          </table>
        </div>
        
        <div style="border: 1px solid #ccc; padding: 10px; margin-bottom: 20px; background-color: #f9f9f9;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 5px;"><strong>Type de paiement:</strong></td>
              <td style="padding: 5px;">${formatPaymentType(payment.paymentType)}</td>
            </tr>
            <tr>
              <td style="padding: 5px;"><strong>Montant:</strong></td>
              <td style="padding: 5px; font-weight: bold;">${new Intl.NumberFormat('fr-FR').format(payment.amount)} ${currency.value}</td>
            </tr>
            <tr>
              <td style="padding: 5px;"><strong>Mode de paiement:</strong></td>
              <td style="padding: 5px;">${formatPaymentMethod(payment.paymentMethod)}</td>
            </tr>
            ${payment.reference ? `
            <tr>
              <td style="padding: 5px;"><strong>Référence:</strong></td>
              <td style="padding: 5px;">${payment.reference}</td>
            </tr>
            ` : ''}
          </table>
        </div>
        
        <div style="margin-top: 40px; display: flex; justify-content: space-between;">
          <div style="width: 45%;">
            <p style="margin-bottom: 40px;">Signature du payeur:</p>
            <div style="border-top: 1px solid #000; margin-top: 5px;"></div>
          </div>
          <div style="width: 45%;">
            <p style="margin-bottom: 40px;">Signature du caissier:</p>
            <div style="border-top: 1px solid #000; margin-top: 5px;"></div>
          </div>
        </div>
        
        <div style="margin-top: 40px; font-size: 10pt; text-align: center; color: #666; border-top: 1px dotted #ccc; padding-top: 10px;">
          <p>${schoolInfo?.data?.address || ''}</p>
          <p>Tel: ${schoolInfo?.data?.phone || ''} - Email: ${schoolInfo?.data?.email || ''}</p>
        </div>
      </div>
    `;

    // Styles d'impression
    const style = document.createElement('style');
    style.textContent = `
      @media print {
        body * {
          visibility: hidden;
        }
        #receipt-for-print, #receipt-for-print * {
          visibility: visible;
        }
        #receipt-for-print {
          position: absolute;
          left: 0;
          top: 0;
          width: 100%;
        }
        @page {
          size: A4;
          margin: 1cm;
        }
      }
    `;
    
    // Ajouter les éléments au corps du document
    const printContainer = document.createElement('div');
    printContainer.id = 'receipt-for-print';
    printContainer.appendChild(receiptElement);
    document.body.appendChild(style);
    document.body.appendChild(printContainer);
    
    
    // Utiliser l'API d'impression native du navigateur
    window.print();
    
    // Nettoyer après l'impression
    setTimeout(() => {
      document.body.removeChild(printContainer);
      document.body.removeChild(style);
    }, 1000);

    ElMessage.success('Reçu généré avec succès');
  } catch (error) {
    console.error('Erreur lors de l\'impression:', error);
    ElMessage.error('Erreur lors de l\'impression du reçu');
  }
};

const editDialogVisible = ref(false);
const selectedPayment = ref<any | null>(null);

// MODIFIER UI : Edit → openGuardedForm fresh<60s (force+frais) + selectedPayment + dialog.
const editPayment = async (row: any) => {
  let opened = false;
  try {
    opened = await openGuardedForm(async () => undefined);
  } catch (err) {
    if (isNoSecretError(err)) {
      ElMessage.warning(mapAccountingError(err));
      void router.push('/comptabilite/setup');
    }
    return;
  }
  if (!opened) return;
  try {
    await ensureUnlock({ force: true, fresh: true });
  } catch (guardErr) {
    if (isNoSecretError(guardErr)) {
      ElMessage.warning(mapAccountingError(guardErr));
      void router.push('/comptabilite/setup');
    } else if (isAccountingLockError(guardErr)) {
      ElMessage.warning(mapAccountingError(guardErr));
    }
    return;
  }
  selectedPayment.value = {
    id: row.id,
    amount: Number(row.amount ?? 0),
    paymentType: String(row.paymentType ?? row.type ?? 'tuition'),
    paymentMethod: String(row.paymentMethod ?? 'cash'),
    comment: String(row.comment ?? ''),
    studentId: Number(props.student?.id ?? row.studentId ?? 0),
  };
  editDialogVisible.value = true;
};

const handlePaymentEdited = async () => {
  editDialogVisible.value = false;
  selectedPayment.value = null;
  await loadPayments();
};

// ANNULER UI : prompt motif optionnel + strictInvoke payment:cancel {id, motif, idempotencyKey}.
// Traçabilité backend : comment taggé [Annulé: motif].
const cancelPayment = async (row: any) => {
  let opened = false;
  try {
    opened = await openGuardedForm(async () => undefined);
  } catch (err) {
    if (isNoSecretError(err)) {
      ElMessage.warning(mapAccountingError(err));
      void router.push('/comptabilite/setup');
    }
    return;
  }
  if (!opened) return;
  let motif = '';
  try {
    const res = await ElMessageBox.prompt(
      `Annuler le paiement de ${Number(row.amount ?? 0)} (${row.reference ?? `N°${row.id}`}) ? Motif optionnel — tracé [Annulé: motif]. Action irréversible côté caisse (contre-écriture).`,
      'Annuler le paiement',
      { inputPlaceholder: 'Motif (optionnel) — ex : erreur de saisie, doublon…', confirmButtonText: 'Oui, annuler', cancelButtonText: 'Retour', type: 'warning' },
    );
    motif = String((res as { value?: unknown })?.value ?? '').trim().slice(0, 200);
  } catch { return; }
  try {
    await ensureUnlock({ force: true, fresh: true });
  } catch (guardErr) {
    if (isNoSecretError(guardErr)) {
      ElMessage.warning(mapAccountingError(guardErr));
      void router.push('/comptabilite/setup');
    } else if (isAccountingLockError(guardErr)) {
      ElMessage.warning(mapAccountingError(guardErr));
    }
    return;
  }
  const payloadWithKey = { id: row.id, motif, idempotencyKey: uuidv4() };
  try {
    await strictInvoke('payment:cancel', payloadWithKey);
  } catch (ipcErr) {
    if (!isAccountingLockError(ipcErr)) {
      ElMessage.error(ipcErr instanceof Error ? ipcErr.message : 'Annulation impossible');
      return;
    }
    try {
      await ensureUnlock({ force: true, fresh: true });
      await strictInvoke('payment:cancel', payloadWithKey);
    } catch (retryErr) {
      ElMessage.error(retryErr instanceof Error ? retryErr.message : 'Annulation impossible');
      return;
    }
  }
  ElMessage.success('Paiement annulé avec succès');
  await loadPayments();
};

// RESTAURER UI : payment:restore (lève le soft-delete + contre-écriture IN, ensureUnlock + confirm).
// La liste payment:getByStudent exclut les annulés (deleted_at filtré backend) : bouton exposé
// pour les lignes annulées quand visibles, idempotent ("déjà actif" sinon).
const restorePayment = async (row: any) => {
  let opened = false;
  try {
    opened = await openGuardedForm(async () => undefined);
  } catch (err) {
    if (isNoSecretError(err)) {
      ElMessage.warning(mapAccountingError(err));
      void router.push('/comptabilite/setup');
    }
    return;
  }
  if (!opened) return;
  try {
    await ElMessageBox.confirm(
      `Restaurer le paiement ${row.reference ?? `N°${row.id}`} de ${Number(row.amount ?? 0)} ? (contre-écriture IN)`,
      'Restaurer le paiement',
      { confirmButtonText: 'Oui, restaurer', cancelButtonText: 'Retour', type: 'info' },
    );
  } catch { return; }
  try {
    await ensureUnlock({ force: true, fresh: true });
  } catch (guardErr) {
    if (isNoSecretError(guardErr)) {
      ElMessage.warning(mapAccountingError(guardErr));
      void router.push('/comptabilite/setup');
    } else if (isAccountingLockError(guardErr)) {
      ElMessage.warning(mapAccountingError(guardErr));
    }
    return;
  }
  const payloadWithKey = { id: row.id, idempotencyKey: uuidv4() };
  try {
    await strictInvoke('payment:restore', payloadWithKey);
  } catch (ipcErr) {
    if (!isAccountingLockError(ipcErr)) {
      ElMessage.error(ipcErr instanceof Error ? ipcErr.message : 'Restauration impossible');
      return;
    }
    try {
      await ensureUnlock({ force: true, fresh: true });
      await strictInvoke('payment:restore', payloadWithKey);
    } catch (retryErr) {
      ElMessage.error(retryErr instanceof Error ? retryErr.message : 'Restauration impossible');
      return;
    }
  }
  ElMessage.success('Paiement restauré avec succès');
  await loadPayments();
};

watch(() => props.visible, (newValue) => {
  if (newValue) {
    loadPayments();
  }
});

watch(() => props.student, () => {
  if (dialogVisible.value) {
    loadPayments();
  }
}, { deep: true });
</script>

<style scoped>
.payment-history {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.summary-cards {
  margin-bottom: 20px;
}

.summary-item {
  text-align: center;
}

.summary-item .label {
  color: var(--el-text-color-secondary);
  font-size: 14px;
  margin-bottom: 8px;
}

.summary-item .value {
  font-size: 18px;
  font-weight: 600;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.summary-item .value.success {
  color: var(--el-color-success);
}

.summary-item .value.warning {
  color: var(--el-color-warning);
}

.scholarship-info {
  color: var(--el-color-success);
  font-size: 0.85em;
  margin-top: 4px;
  display: block;
}
</style>
