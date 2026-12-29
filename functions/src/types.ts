export interface LegalDocs {
  ktp: boolean;
  kk: boolean;
  skuOrNib: boolean;
  npwp: boolean;     
}

export interface UserProfile {
  uid: string;
  ownerName: string;
  businessName: string;
  businessCategory: string;   
  startedAt: string;          
  hasSeparateAccount: boolean; 
  hasBusinessQris: boolean;    
  legalDocs: LegalDocs;
  createdAt: string;
  updatedAt: string;
  targetPlafond?: number;
  targetTenorMonths?: number;
}

export type TransactionType = "income" | "expense";
export type TransactionChannel = "cash" | "qris" | "transfer";
export type SourceType = "receipt_img" | "wa_chat_txt" | "qris_mutation" | "manual";
export type TransactionStatus = "draft" | "confirmed";

export interface Transaction {
  id?: string;
  date: string;                
  monthKey: string;            
  type: TransactionType;       
  amount: number;              
  category: string;            
  description: string;         
  channel: TransactionChannel; 
  sourceType: SourceType;      
  sourceId?: string;           
  confidence: number;          
  needsReview: boolean;        
  isDuplicate: boolean;        
  status: TransactionStatus;  
  createdAt: string;
}

export interface MonthlySummary {
  monthKey: string;       
  totalIncome: number;    
  totalExpense: number;   
  netProfit: number;      
  digitalIncome: number;  
  digitalTxRatio: number; 
  txCount: number;        
  updatedAt: string;
}

export interface ScoreBreakdown {
  stability: number;    // maks 20
  trend: number;        // maks 15
  digitalTrail: number; // maks 15
  separation: number;   // maks 15
  legality: number;     // maks 15
  repayment: number;    // maks 20
}

export interface ReadinessScore {
  totalScore: number; 
  breakdown: ScoreBreakdown;
  categoryLabel: "Belum Siap" | "Perlu Perbaikan" | "Siap Ajukan";
  calculatedAt: string;
  loanTarget?: {
  targetPlafond: number;
  targetTenorMonths: number;
  source: "input" | "profile";
} | null;
}

export type KurBankName = "BRI" | "BNI" | "Bank Mandiri";

export interface KurSimulationResult {
  targetPlafond: number;
  tenorMonths: number;
  bankName?: KurBankName;
  productName: "KUR Super Mikro" | "KUR Mikro" | "Di atas batas KUR Mikro";
  annualInterestRate: number;       // 0.03 (3%) atau 0.06 (6%)
  monthlyInstallment: number;       // Cicilan per bulan
  averageNetProfit: number;         // Rata-rata laba bersih bulanan
  installmentToProfitRatio: number; // Rasio cicilan terhadap laba (batas aman <= 0.30)
  isSafe: boolean;                  // true jika cicilan <= 30% laba bersih
  maxSafePlafond: number;           // Plafon maksimal yang masih aman dicicil
  recommendation: string;           // Pesan singkat hasil simulasi
}

export interface LoanTargetInput {
  targetPlafond?: number;
  targetTenorMonths?: number;
}