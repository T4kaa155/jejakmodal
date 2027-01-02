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
  isDateGuessed?: boolean; // tanggal tidak tertulis di nota, diisi hari ini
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
  duplicateOf?: string; // ID transaksi yang diduga sama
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

export interface MonthTotals {
  income: number;
  expense: number;
  netProfit: number;
  txCount: number;
}

export interface MonthFacts {
  monthKey: string;
  isPartial: boolean; // bulannya belum selesai
  isEarly: boolean; // baru beberapa hari, jangan tampilkan naik turunnya
  period: { from: string; to: string };
  comparedTo: { from: string; to: string } | null;
  current: MonthTotals;
  previous: MonthTotals | null;
  expenseCategories: Array<{ category: string; amount: number; change: number | null }>;
  highlights: Array<{
    id:
      | "few_records"
      | "early_month"
      | "back_to_profit"
      | "loss"
      | "income_down"
      | "expense_faster"
      | "category_up"
      | "income_up"
      | "pending";
    tone: "good" | "warning" | "info";
    text: string;
  }>;
}

export interface MonthStory extends MonthFacts {
  headline: string;
  story: string;
  nextStep: string;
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
  monthKey?: string;
  loanTarget?: {
  targetPlafond: number;
  targetTenorMonths: number;
  source: "input" | "profile";
} | null;
}

export interface ScoreAdvice {
  totalScore: number;
  categoryLabel: ReadinessScore["categoryLabel"];
  nextCategory: { label: ReadinessScore["categoryLabel"]; pointsNeeded: number } | null;
  potentialScore: number; // kalau semua langkah yang poinnya pasti sudah dilakukan
  summary: string;
  steps: Array<{
    id: string;
    title: string;
    points: number | null; // null kalau belum bisa dihitung
    why: string;
    firstStep: string;
  }>;
}

export type KurBankName = "BRI" | "BNI" | "Bank Mandiri";

export interface KurSimulationResult {
  targetPlafond: number;
  tenorMonths: number;
  bankName?: KurBankName;
  productName: "KUR Super Mikro" | "KUR Mikro" | "Di atas batas KUR Mikro";
  annualInterestRate: number;       
  monthlyInstallment: number;       
  averageNetProfit: number;         
  installmentToProfitRatio: number; 
  isSafe: boolean;                  
  maxSafePlafond: number;           
  recommendation: string;           
}

export interface LoanTargetInput {
  targetPlafond?: number;
  targetTenorMonths?: number;
}

export type Level = "low" | "medium" | "high";
export type ReviewSource =
  | "gofood"
  | "grabfood"
  | "shopeefood"
  | "wa_chat"
  | "manual";

export interface Review {
  id: string;
  source: ReviewSource;
  text: string;
  rating: number | null;
  date: string | null;
  sentiment: "positive" | "mixed" | "negative";
  menus: string[];
  createdAt: string;
}

export interface Persona {
  id: string;
  name: string;
  share: number; // porsi dari ulasan, bukan dari seluruh pembeli
  summary: string;
  priceSensitivity: Level;
  likes: string[];
  complaints: string[];
  quotes: Array<{ reviewId: string; text: string }>;
  reviewIds?: string[]; // kosong di persona yang dibuat sebelum 1 Jan 2027
}

export interface PersonaAnswer {
  personaId: string;
  name: string;
  question: string;
  answer: string;
  basis: "reviews" | "guess" | "unknown";
  quotes: Persona["quotes"];
}

export interface PersonaSet {
  reviewCount: number;
  confidenceLevel: Level;
  personas: Persona[];
  wishes: Array<{ text: string; count: number; reviewIds: string[] }>;
  createdAt: string;
}

export interface Idea {
  type: "price_change" | "new_menu" | "promo";
  description: string;
  menuName?: string;
  currentPrice?: number;
  newPrice?: number;
}

export interface Reaction {
  personaId: string;
  name: string;
  share: number;
  reaction: "stay" | "unsure" | "leave";
  reason: string;
  quotes: Persona["quotes"];
  isAdjusted: boolean; // true kalau dinaikkan aturan server, bukan tebakan AI
}

export interface IdeaFinance {
  averageNetProfit: number | null; // null kalau belum ada transaksi
  maxCustomerLoss: number | null;  // hanya untuk kenaikan harga
  note: string | null;
}

export interface IdeaTest {
  testId: string;
  idea: Idea;
  verdict: "go" | "revise" | "stop";
  riskShare: number; // porsi yang pindah + setengah porsi yang ragu
  isBorderline: boolean; // kelompok yang ragu bisa mengubah keputusan
  summary: string;
  reactions: Reaction[];
  finance: IdeaFinance;
  suggestion: string;
  confidenceLevel: Level;
  warnings: string[];
  realResultsUsed: number; // hasil Uji Nyata yang dipakai mengoreksi tebakan
  promos?: Partial<Record<PromoChannel, PromoSet>>;
  realResult?: RealResult;
  createdAt: string;
}

/** idea bisa langsung dikirim ke /testIdea. */
export interface SuggestedIdea {
  idea: Idea;
  reason: string;
  evidence: Array<{
    text: string;
    reviewIds: string[];
    isQuote: boolean; // false: permintaan yang dirangkum dari beberapa ulasan
  }>;
  personas: Array<{ personaId: string; name: string }>;
}

export interface IdeaSuggestions {
  ideas: SuggestedIdea[];
  previousIdeas: Idea[]; // dari pencarian sebelumnya, supaya tidak diusulkan lagi
  personasCreatedAt: string;
  createdAt: string;
}

export interface SalesPeriod {
  from: string;
  to: string;
  salesCount: number;
  revenue: number;
}

export interface RealResult {
  startDate: string;
  outcome: "as_predicted" | "better" | "worse" | "unclear" | "not_enough_data";
  scope: "menu" | "all";
  before: SalesPeriod;
  after: SalesPeriod;
  predictedChange: number;
  salesChange: number | null;
  salesChangeRange: { low: number; high: number } | null; // rentang wajar
  summary: string;
  nextCheckDate: string | null;
  warnings: string[];
  createdAt: string;
}

export type PromoChannel = "whatsapp" | "instagram";

export interface Promo {
  personaId: string;
  name: string;
  caption: string;
  reason: string;
  needsCheck: string[]; // angka atau janji di caption yang tidak ada di ide
}

export interface PromoSet {
  promos: Promo[];
  warnings: string[];
  createdAt: string;
}

export interface LandingScoreFactor {
  key: keyof ScoreBreakdown;
  label: string;
  score: number;
  maxScore: number;
}

/** Isi landing page. Bentuknya dipakai frontend, jadi ubah di kedua repo. */
export interface LandingData {
  brandName: string;
  tagline: string;
  hero: {
    subtitle: string;
    primaryCtaLabel: string;
    secondaryCtaLabel: string;
    stallSignText: string;
    floatingBadges: string[];
  };
  problems: Array<{ title: string; description: string }>;
  pillars: Array<{ step: number; title: string; description: string }>;
  steps: Array<{ step: number; title: string; description: string }>;
  featuredHighlight: { title: string; description: string };
  highlights: Array<{ title: string; description: string }>;
  faqs: Array<{ question: string; answer: string }>;
  disclaimer: string;
  scorePreview: {
    totalScore: number;
    categoryLabel: ReadinessScore["categoryLabel"];
    isLiveDemoSnapshot: boolean;
    targetPlafond: number | null;
    targetTenorMonths: number | null;
    factors: LandingScoreFactor[];
  };
  endpoints: {
    health: string;
    dashboard: string;
    simulateKur: string;
    deleteAccountData: string;
  };
  updatedAt: string;
}
