import { Grade } from '@/types/grade';

export interface IPaymentData {
    id?: number;
    amount: number;
    paymentType: string;
    paymentMethod: string;
    created_at?: Date;
    studentId: number;
    installmentNumber?: number;
    schoolYear?: string;
    comment?: string;
    scholarshipId?: number;
    baseAmount?: number;
    scholarshipAmount?: number;
    adjustedAmount?: number;
    scholarshipPercentage?: number;
}

export interface IPaymentConfigData {
    id?: number;
    classId: string;
    annualAmount: number;
    allowScholarship: boolean;
    scholarshipPercentages: number[];
    scholarshipCriteria: string;
}

export interface IProfessorPaymentData {
    id?: number;
    professorId: number;
    amount: number;
    type: string;
    paymentMethod: string;
    month: string;
    reference?: string;
    comment?: string;
    isPaid: boolean;
    grossAmount?: number;
    netAmount?: number;
    deductions?: any[];
    additions?: any[];
}

export interface IScholarshipData {
    id?: number;
    studentId: number;
    percentage: number;
    reason?: string;
    schoolYear: string;
    isActive: boolean;
}

export interface IPaymentServiceParams {
    saveConfig: {
        classId: string;
        annualAmount: number;
        allowScholarship: boolean;
        scholarshipPercentages: number[];
        scholarshipCriteria: string;
    };
    addPayment: {
        studentId: number;
        amount: number;
        paymentType: string;
        paymentMethod: string;
        installmentNumber?: number;
        schoolYear?: string;
        comment?: string;
        scholarshipPercentage?: number;
        scholarshipAmount?: number;
        adjustedAmount?: number;
        baseAmount?: number;
    };
    addProfessorPayment: {
        professorId: number;
        amount: number;
        type: string;
        paymentMethod: string;
        month: string;
        reference?: string;
        comment?: string;
        grossAmount?: number;
        netAmount?: number;
        deductions?: any[];
        additions?: any[];
    };
    updateProfessorPayment: {
        id: number;
        isPaid?: boolean;
        amount?: number;
        type?: string;
        paymentMethod?: string;
        month?: string;
        reference?: string;
        comment?: string;
        grossAmount?: number;
        netAmount?: number;
        deductions?: any[];
        additions?: any[];
    };
    assignScholarship: {
        studentId: number;
        configId: number;
        percentage: number;
        reason?: string;
    };
}

export interface IPaymentServiceResponse {
    success: boolean;
    data: IPaymentData | IPaymentConfigData | IProfessorPaymentData | IScholarshipData | any | null;
    message: string;
    error: string | null;
}

export interface PaymentConfig {
  /** Id DB préservé par buildPaymentConfigList — requis pour l'édition en place
   *  (backend isOwnTarget, jamais ALREADY_CONFIGURED sur sa propre ligne). */
  id?: number;
  classId: string;
  className: string;
  annualAmount: number;
  inscriptionFee: number;
  reInscriptionFee: number;
  allowScholarship: boolean;
  scholarshipPercentages?: number[];
  scholarshipCriteria?: string;
  /** Année canonique de la ligne (préservée par buildPaymentConfigList). */
  schoolYear?: string;
}

export interface PaymentConfigCreateInput {
  id?: number;
  classId: string;
  annualAmount: number;
  inscriptionFee: number;
  reInscriptionFee: number;
  allowScholarship: boolean;
  scholarshipPercentages?: number[];
  scholarshipCriteria?: string;
  schoolYear?: string;
  overwrite?: boolean;
}

export interface PaymentConfigUpdateInput extends PaymentConfigCreateInput {
  id: number;
}

export interface PaymentConfigResponse {
  success: boolean;
  data: PaymentConfig | null;
  message: string;
  error: string | null;
}

/** Contrat IPC `payment:copyConfigWithoutPrices` — copie TOUT par défaut.
 * - `resetPrices?` : opt-in explicite (défaut false → prix conservés).
 * - `copyTranches?` / `copyFeeItems?` : tranches/échéancier + rubriques (défaut true).
 * - `copyCustom?` : config personnalisée/échéancier (défaut true, ignoré par vieux backend).
 * Champs inconnus ignorés par les vieux backends (compat avant/après). */
export interface PaymentCopyConfigInput {
  sourceClassId: string;
  targetClassIds: string[];
  overwrite?: boolean;
  copyTranches?: boolean;
  copyFeeItems?: boolean;
  resetPrices?: boolean;
  copyCustom?: boolean;
  schoolYear?: string;
}

export interface StudentPaymentData {
  payments: IPaymentData[];
  baseAmount: number;
  scholarshipPercentage: number;
  scholarshipAmount: number;
  adjustedAmount: number;
}

export interface PaymentAmounts {
  paid: number;
  remaining: number;
  studentId: number;
  baseAmount: number;
  scholarshipPercentage: number;
  scholarshipAmount: number;
  adjustedAmount: number;
}

export interface TranchConfig {
  id: string;
  tranchName: string;
  tranchMonthCount: number;
  amount: number;
}

export interface PaymentScheduleConfig {
  id?: number;
  gradeId: number;
  paymentMode: 'monthly' | 'installments' | 'custom';
  schedules: PaymentSchedule[];
  totalAmount: number;
  isActive: boolean;
  schoolYear?: string;
}

export interface PaymentSchedule {
  id?: number;
  name: string;
  amount: number;
  dueDate: Date;
  order: number;
  isRecurring?: boolean;
  description?: string;
}

/** Priorité d'imputation inscription → scolarité → tranches (stockée en monthlyConfig). */
export type PaymentImputationPriority =
  | 'inscription_tuition_tranches'
  | 'tuition_inscription_tranches'
  | 'inscription_tranches_tuition';

export const DEFAULT_IMPUTATION_PRIORITY: PaymentImputationPriority = 'inscription_tuition_tranches';

export const IMPUTATION_PRIORITY_OPTIONS: ReadonlyArray<{ value: PaymentImputationPriority; label: string }> = [
  { value: 'inscription_tuition_tranches', label: 'Inscription → Scolarité → Tranches' },
  { value: 'tuition_inscription_tranches', label: 'Scolarité → Inscription → Tranches' },
  { value: 'inscription_tranches_tuition', label: 'Inscription → Tranches → Scolarité' },
] as const;

export interface CustomPaymentConfig {
  id?: number;
  gradeId: number;
  name: string;
  paymentType: 'monthly' | 'installments' | 'custom';
  
  // Pour les mensualités
  monthlyConfig?: {
    numberOfMonths: number;
    startMonth: number; // 1-12
    monthlyAmount: number;
    excludedMonths?: number[]; // Mois exclus (vacances, etc.)
    /** Ordre d'imputation des paiements, reflété sur le reçu. Défaut FIRST_FIRST. */
    paymentImputationOrder?: 'FIRST_FIRST' | 'LAST_FIRST' | 'LAST2_THEN_FIRST' | 'LAST3_THEN_FIRST';
    /** Priorité d'imputation inscription → scolarité → tranches. Défaut inscription_tuition_tranches. */
    paymentPriority?: PaymentImputationPriority;
  };
  
  // Pour les tranches
  installmentConfig?: {
    numberOfInstallments: number;
    installments: {
      name: string;
      percentage: number;
      dueMonth: number;
      amount?: number;
      /** Ordre persistant (position dans le tableau). */
      order?: number;
    }[];
  };
  
  // Pour configuration personnalisée
  customSchedule?: {
    schedules: PaymentSchedule[];
  };
  
  totalAnnualAmount: number;
  isDefault: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IPaymentAnnualConfig{
  id?: number;
  trancheCount?: number;
  gradeId?:number
  tranches?:ITranchConfig[]
}

export interface ITranchConfig {
  id?: number;
  tranchName?: string;
  tranchMonthCount?: number;
  entries?:ITrancheEntry[]
}

export interface ITrancheEntry {
  id?: number;
  startDate?: Date;
  endDate?: Date;
}

export interface PaymentAnnualConfig{
  id?: number;
  trancheCount?: number;
  grade?:Grade
  gradeId?:number
  tranches?:TranchConfig[]
}


