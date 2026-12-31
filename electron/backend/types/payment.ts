export interface IPaymentData {
    id?: number;
    amount: number;
    paymentType: string;
    paymentMethod: string;
    createdAt?: Date;
    studentId: number;
    installmentNumber?: number;
    schoolYear?: string;
    comment?: string;
    scholarshipId?: number;
    baseAmount?: number;
    scholarshipAmount?: number;
    adjustedAmount?: number;
    scholarshipPercentage?: number;
    reference?: string;
    receiptNumber?: string;
    scholarshipAppliedOnAnnual?: boolean;
    annualScholarshipPercentage?: string | number;
    annualScholarshipAmount?: number;
    annualAmountAfterScholarship?: number;
    baseAnnualAmount?: number;
}

export interface IPaymentAnnualConfigData {
    id?: number;
    trancheCount: number;
    tranches: ITranchConfigData[];
    grade_id: number;
    
}

export interface ITranchConfigData {
    id?: number;
    tranchMonthCount: number;
    entries: ITrancheEntryData[];
}

export interface ITrancheEntryData {
    id?: number;
    startDate: string;
    endDate: string;
}

export interface IPaymentConfigData {
    id?: number;
    classId: string;
    annualAmount: number;
    inscriptionFee: number;
    reInscriptionFee: number;
    allowScholarship: boolean;
    scholarshipPercentages: number[];
    scholarshipCriteria: string;
    schoolYear?: string;
    overwrite?: boolean;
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
    hoursTotal?: number;
    hourlyRate?: number;
    salarySlipId?: number;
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

export interface IInscriptionFee {
    id?: number;
    inscriptionFeeAmount?: number;
    grade?: {
        id: number;
        name: string;
    };
}

export interface IPaymentFee {
    id?: number;
    mensualityAmount?: number;
    grade: {
        id: number;
        name: string;
    };
}

export interface ITranchConfig {
    id?: number;
    tranchName?: string;
    tranchMonthCount?: number;
    grade: {
        id: number;
        name: string;
    };
}
