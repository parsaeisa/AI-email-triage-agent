import { Annotation } from "@langchain/langgraph";

export type TriageCategory = "billing" | "inventory" | "both";

/** Structured data extracted from the raw email by `ingestEmailNode`. */
export interface ExtractedEntities {
  orderIds: string[];
  skus: string[];
  amounts: number[];
  productNames: string[];
}

/** A state-changing tool call proposed by an agent but NOT yet executed. */
export interface PendingAction {
  toolName: string;
  args: Record<string, unknown>;
  /** Human-readable summary shown to the operator. */
  description: string;
}

/** Result of the critic node. */
export interface ReflectionResult {
  approved: boolean;
  feedback: string;
}

/** Payload sent to the human operator via `interrupt()`. */
export interface ApprovalRequest {
  proposedActions: PendingAction[];
  draftResponse: string;
  senderEmail: string;
  reviewerNote: string;
  revisionsUsed: number;
}

/** Value the operator resumes the graph with (`new Command({ resume })`). */
export interface HumanDecision {
  approved: boolean;
  editedResponse?: string;
}

export interface DispatchResult {
  executedActions: { toolName: string; result: string }[];
  emailSent: boolean;
  sentTo: string;
}

/** Last-write-wins channel with a typed default. */
const replace = <T>(defaultValue: () => T) =>
  Annotation<T>({ reducer: (_prev, next) => next, default: defaultValue });

/** Maximum number of reflection-driven rewrites before escalating to a human. */
export const MAX_REVISIONS = 2;

export const EmailState = Annotation.Root({
  rawEmail: Annotation<string>,

  // --- ingest ---
  senderEmail: replace<string>(() => ""),
  intent: replace<string>(() => ""),
  entities: replace<ExtractedEntities>(() => ({
    orderIds: [],
    skus: [],
    amounts: [],
    productNames: [],
  })),

  // --- triage ---
  category: replace<TriageCategory | null>(() => null),

  // --- specialist agents ---
  // Each agent overwrites only its own slice, so a revision pass never
  // duplicates actions or findings.
  billingFindings: replace<string[]>(() => []),
  inventoryFindings: replace<string[]>(() => []),
  billingActions: replace<PendingAction[]>(() => []),
  inventoryActions: replace<PendingAction[]>(() => []),
  draftResponse: replace<string>(() => ""),

  // --- reflection loop ---
  reflection: replace<ReflectionResult | null>(() => null),
  /** Incremented every time the reviewer rejects a draft. */
  revisionCount: replace<number>(() => 0),

  // --- human in the loop ---
  humanDecision: replace<HumanDecision | null>(() => null),

  // --- dispatch ---
  dispatchResult: replace<DispatchResult | null>(() => null),
});

export type EmailStateType = typeof EmailState.State;
export type EmailStateUpdate = typeof EmailState.Update;
