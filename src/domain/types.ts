import type {
  AgentAnalysis,
  Confidence,
  Discrepancy,
  Evidence,
  SourceResident,
  SourceTransaction,
} from "./schema";

export type {
  AgentAnalysis,
  Confidence,
  Discrepancy,
  Evidence,
} from "./schema";

export interface DecisionAllocation {
  residentId: string;
  chargeId: string | null;
  amountMinor: number; // positive magnitude; sign is inherited from the bank movement
}

export interface ManualDecision {
  transactionId: string;
  action: "assign" | "exclude" | "reset";
  allocations: DecisionAllocation[]; // replaces every allocation on this transaction
  note: string;
  at: string; // ISO timestamp; history order is the order in which decisions were applied
}

export interface AppliedAllocation extends DecisionAllocation {
  transactionId: string;
  signedMinor: number;
  confidence: Confidence;
  reason: string;
  evidence: Evidence[];
  method: "automatic" | "manual";
}

export interface MonthRow {
  month: string | null;
  chargedMinor: number;
  dueMinor: number;
  futureMinor: number;
  unknownDueMinor: number;
  actualMinor: number;
  remainingMinor: number;
  reportedPaymentsMinor: number | null;
  reportedBalanceMinor: number | null;
  differenceMinor: number | null;
  status: "paid" | "partial" | "unpaid" | "future" | "unknown" | "credit";
}

export type ResidentStatus =
  "paid" | "partial" | "unpaid" | "credit" | "future" | "review";
export interface ResidentResult extends SourceResident {
  chargedMinor: number;
  dueMinor: number;
  futureMinor: number;
  unknownDueMinor: number;
  receivedMinor: number;
  refundedMinor: number;
  actualMinor: number;
  balanceMinor: number | null; // outstanding matured charges, indicative for incomplete bank coverage
  creditMinor: number | null; // net amount above all known charges, including future charges
  differenceMinor: number | null; // bank actual minus reported payments
  unallocatedMonthMinor: number;
  months: MonthRow[];
  allocations: AppliedAllocation[];
  status: ResidentStatus;
  confidence: Confidence | null;
}
export interface TransactionResult extends SourceTransaction {
  applied: AppliedAllocation[];
  remainingMinor: number; // absolute unmatched part
  status: "matched" | "partial" | "review" | "excluded" | "ignored";
  reviewReason: string | null;
  blocked: boolean; // structural error that manual reassignment cannot override
}
export interface Summary {
  residentCount: number;
  transactionCount: number;
  chargedMinor: number;
  dueMinor: number;
  futureMinor: number;
  actualMinor: number;
  receivedMinor: number;
  refundedMinor: number;
  balanceMinor: number;
  creditMinor: number;
  reviewCount: number;
  matchedCount: number;
  paidCount: number;
}
export interface Reconciliation {
  metadata: AgentAnalysis["metadata"];
  residents: ResidentResult[];
  transactions: TransactionResult[];
  unmatched: TransactionResult[];
  discrepancies: Discrepancy[];
  decisions: ManualDecision[];
  summary: Summary;
}
