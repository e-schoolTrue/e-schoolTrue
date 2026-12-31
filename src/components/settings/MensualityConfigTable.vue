<script lang="ts" setup>
import {computed, reactive, ref} from 'vue'
import {Icon} from "@iconify/vue";
import { PaymentConfig, type CustomPaymentConfig } from '@/types/payment';
import { imputationOrderLabel, normalizeImputationOrder } from '@/composables/useImputationOrder';


const props = withDefaults(defineProps<{ configs: PaymentConfig[]; customConfigs?: CustomPaymentConfig[] }>(), {
  customConfigs: () => []
})

/** Ordre d'imputation par classe (depuis les configs personnalisées, défaut FIRST_FIRST). */
const orderByClass = computed(() => {
  const map = new Map<string, string>();
  for (const c of props.customConfigs ?? []) {
    const order = normalizeImputationOrder(c.monthlyConfig?.paymentImputationOrder);
    map.set(String(c.gradeId), imputationOrderLabel(order));
  }
  return map;
})
function orderForClass(classId: unknown): string {
  return orderByClass.value.get(String(classId)) ?? imputationOrderLabel('FIRST_FIRST');
}

/** Normalisation d'identifiant — `String(Number())` pour comparer `===` sans `==`. */
const normId = (v: unknown): string => String(Number(v));

/** ANTI-DOUBLON : classes présentes côté custom (normalisation normId + ===). */
const customByClass = computed<Set<string>>(() => {
  const set = new Set<string>();
  for (const c of props.customConfigs ?? []) {
    set.add(normId((c as CustomPaymentConfig).gradeId));
  }
  return set;
});
function hasCustom(classId: unknown): boolean {
  return customByClass.value.has(normId(classId));
}
const paginator = reactive({
  totalPage: 0,
  currPage: 1,
  pageSize: 15
})
const searchText = ref("")
const filteredList = computed(() => {
  const result = props.configs?.filter((config: PaymentConfig) => {
    return Object.keys(config).some((key: string) => String((config as any)[key]).toLowerCase().includes(searchText.value.toLowerCase()))
  })
  paginator.totalPage = Math.ceil(result.length / paginator.pageSize)
  return result?.slice((paginator.currPage - 1) * paginator.pageSize, paginator.currPage * paginator.pageSize)
})

const emits = defineEmits<{
  (e:"openUpdateForm", currConfig:PaymentConfig):any
  (e:"openCopyForm", currConfig:PaymentConfig):any
}>()


</script>

<template>
  <el-space direction="vertical" fill>
    <el-text type="primary" size="large">
      Configuration des mensualités
    </el-text>
    <el-input v-model="searchText" style="max-width: 600px ; font-size: 14px; font-family: Candara , sans-serif "
              placeholder="tapez quelques choses">
      <template #prepend>
        <el-icon>
          <Icon icon="carbon:search"/>
        </el-icon>
      </template>
    </el-input>
    <el-table :data="filteredList" border empty-text="Aucune configuration trouvée" :max-height="'60vh'">
        <el-table-column prop="className" label="Classe" />
        <el-table-column label="Frais d'inscription">
            <template #default="{ row }">
            <currency-display :amount="row.inscriptionFee" />
            </template>
        </el-table-column>

        <el-table-column label="Frais de Scolarité">
            <template #default="{ row }">
            <currency-display :amount="row.annualAmount" />
            </template>
        </el-table-column>

        <el-table-column label="Frais de ré-inscription">
            <template #default="{ row }">
            <currency-display :amount="row.reInscriptionFee" />
            </template>
        </el-table-column>

        <el-table-column prop="reduction" label="Bourse" >
            <template #default="{ row }">
              <el-tag v-if="row.allowScholarship" type="success">Oui</el-tag>
              <el-tag v-else type="danger">Non</el-tag>
            </template>
        </el-table-column>
        <el-table-column label="Ordre imputation" min-width="180">
            <template #default="{ row }">
              <el-tag type="info">{{ orderForClass(row.classId) }}</el-tag>
            </template>
        </el-table-column>
        <el-table-column label="Custom ?" width="190">
            <template #default="{ row }">
              <!-- Coexistence normale : normal (montants) + custom (échéancier) cohabitent
                par classe — simple badge info, pas de collision bloquante. -->
              <el-tag v-if="hasCustom(row.classId) && Number(row.annualAmount) > 0" type="info" size="small">Normal + Custom</el-tag>
              <el-tag v-else-if="hasCustom(row.classId)" type="success" size="small">Custom seul</el-tag>
              <el-tag v-else type="info" size="small">—</el-tag>
            </template>
        </el-table-column>
        <el-table-column label="Actions" width="220">
        <template #default="scope">
          <div class="row-actions">
            <el-button @click="emits('openUpdateForm' , scope.row)" size="small">Modifier</el-button>
            <el-button @click="emits('openCopyForm' , scope.row)" size="small" type="info" plain>Copier vers…</el-button>
          </div>
        </template>
      </el-table-column>
    </el-table>
    <el-row justify="center" style="height: 100px">
      <el-pagination
          @current-change="(value:number)=>paginator.currPage=value"
          :current-page="paginator.currPage"
          background
          layout="prev, pager, next"
          :page-size="paginator.pageSize"
          :page-count="paginator.totalPage"
          :total="paginator.totalPage"
      />
    </el-row>
  </el-space>
</template>

<style scoped>
:deep(.el-table--border th.el-table__cell) {
  background-color: #909399 !important;
  color: #ffffff !important;
}

.el-text {
  font-family: "Arial Black";
}


.el-table {
  background-color: #ffffff;
}

.el-space {
  width: 100%;
  padding-left: 10px;
  background-color: #ffffff;
}

/* Actions : flex wrap gap (évite chevauchement), boutons small. */
.row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.row-actions .el-button {
  margin-left: 0;
}

:deep(.el-dialog__body) {
  max-height: 70vh;
  overflow-y: auto;
}

</style>
