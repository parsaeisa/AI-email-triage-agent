import "dotenv/config";
import { ChatAnthropic } from "@langchain/anthropic";
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { interrupt } from "@langchain/langgraph";
import { z } from "zod";

import {
  MAX_REVISIONS,
  type ApprovalRequest,
  type EmailStateType,
  type EmailStateUpdate,
  type HumanDecision,
  type PendingAction,
} from "../types/state.js";
import { billingTools, billingWriteToolNames } from "../tools/billingTools.js";
import { inventoryTools, inventoryWriteToolNames } from "../tools/inventoryTools.js";

const MAX_TOOL_ITERATIONS = 6;

const makeModel = (): ChatAnthropic => new ChatAnthropic({ model: process.env.MODEL_NAME});

/** Company tone policy shared by the writer agents and the reviewer. */
const TONE_POLICY = `Company tone policy:
- Warm, professional and concise; address the customer by first name.
- Apologise once, sincerely, when we caused an inconvenience. Never blame the customer.
- Never promise anything that is not backed by the account/inventory data or a pending approved action.
- Quote monetary amounts with two decimals and a currency symbol.
- Sign off as "The Support Team".`;

const ingestSchema = z.object({
  senderEmail: z.string().describe("The customer's email address (from the From header or signature)"),
  intent: z.string().describe("One-sentence summary of what the customer wants"),
  entities: z.object({
    orderIds: z.array(z.string()),
    skus: z.array(z.string()),
    amounts: z.array(z.number()),
    productNames: z.array(z.string()),
  }),
});

export async function ingestEmailNode(state: EmailStateType): Promise<EmailStateUpdate> {
  const extractor = makeModel().withStructuredOutput(ingestSchema, { method: "jsonSchema" });
  const result = await extractor.invoke([
    new SystemMessage("Extract structured information from the raw customer support email."),
    new HumanMessage(state.rawEmail),
  ]);

  return { senderEmail: result.senderEmail.toLowerCase(), intent: result.intent, entities: result.entities };
}

const triageSchema = z.object({
  category: z.enum(["billing", "inventory", "both"]),
  reasoning: z.string(),
});

export async function triageRouterNode(state: EmailStateType): Promise<EmailStateUpdate> {
  const classifier = makeModel().withStructuredOutput(triageSchema, { method: "jsonSchema" });
  const result = await classifier.invoke([
    new SystemMessage(
      `Classify the support issue.
- "billing": subscriptions, charges, refunds, account balance only.
- "inventory": stock availability or order changes only.
- "both": needs both systems, e.g. an ordered item is out of stock and the customer wants a refund.`,
    ),
    new HumanMessage(`Intent: ${state.intent}\nEntities: ${JSON.stringify(state.entities)}\n\nEmail:\n${state.rawEmail}`),
  ]);

  return { category: result.category };
}

interface AgentRunResult {
  findings: string[];
  actions: PendingAction[];
  draft: string;
}

/**
 * Runs a ReAct-style loop with a set of tools.
 *
 * Read-only tools execute immediately. Tools listed in `writeToolNames` are
 * NOT executed here: the call is recorded as a `PendingAction` and the model
 * is told it has been queued. They only run in `dispatchEmailNode`, after a
 * human has approved them. This is what makes the human gate meaningful.
 */
async function runToolAgent(params: {
  systemPrompt: string;
  userPrompt: string;
  tools: StructuredToolInterface[];
  writeToolNames: readonly string[];
}): Promise<AgentRunResult> {
  const { systemPrompt, userPrompt, tools, writeToolNames } = params;
  const model = makeModel().bindTools(tools);
  const toolsByName = new Map(tools.map((t) => [t.name, t]));
  const messages: BaseMessage[] = [new SystemMessage(systemPrompt), new HumanMessage(userPrompt)];

  const findings: string[] = [];
  const actions: PendingAction[] = [];
  let draft = "";

  for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
    const response: AIMessage = await model.invoke(messages);
    messages.push(response);

    const calls = response.tool_calls ?? [];
    if (calls.length === 0) {
      draft = typeof response.content === "string" ? response.content : JSON.stringify(response.content);
      break;
    }

    for (const call of calls) {
      const callId = call.id ?? `${call.name}-${i}`;
      const t = toolsByName.get(call.name);
      let output: string;

      if (!t) {
        output = JSON.stringify({ error: `Unknown tool ${call.name}` });
      } else if (writeToolNames.includes(call.name)) {
        actions.push({
          toolName: call.name,
          args: call.args,
          description: `${call.name}(${JSON.stringify(call.args)})`,
        });
        output = JSON.stringify({ status: "queued_pending_human_approval", note: "Not executed yet." });
      } else {
        output = String(await t.invoke(call.args));
        findings.push(`${call.name}(${JSON.stringify(call.args)}) -> ${output}`);
      }
      messages.push(new ToolMessage({ content: output, tool_call_id: callId }));
    }
  }

  return { findings, actions, draft };
}

function revisionContext(state: EmailStateType): string {
  if (!state.reflection || state.reflection.approved) return "";
  return `\n\nYour previous draft was REJECTED by the reviewer. Fix these issues:\n${state.reflection.feedback}\n\nPrevious draft:\n${state.draftResponse}`;
}

export async function billingAgentNode(state: EmailStateType): Promise<EmailStateUpdate> {
  const inventoryNotes =
    state.inventoryFindings.length > 0
      ? `\n\nInventory findings already gathered:\n${state.inventoryFindings.join("\n")}\nInventory actions already proposed: ${JSON.stringify(state.inventoryActions)}`
      : "";
  const priorDraft =
    state.category === "both" && state.draftResponse && !revisionContext(state)
      ? `\n\nDraft written so far by the inventory agent (merge and extend it):\n${state.draftResponse}`
      : "";

  const result = await runToolAgent({
    systemPrompt: `You are a billing support specialist. Use tools to verify the account balance, subscription status and order totals BEFORE proposing changes. State-changing tools are queued for human approval, not executed immediately, so write the email as "we have processed / will process" accordingly and never state a final balance you have not computed from verified data.
When done, reply with ONLY the complete customer email body (no tool calls).
${TONE_POLICY}`,
    userPrompt: `Customer: ${state.senderEmail}\nIntent: ${state.intent}\nEntities: ${JSON.stringify(state.entities)}\n\nEmail:\n${state.rawEmail}${inventoryNotes}${priorDraft}${revisionContext(state)}`,
    tools: billingTools,
    writeToolNames: billingWriteToolNames,
  });

  return { billingFindings: result.findings, billingActions: result.actions, draftResponse: result.draft };
}

export async function inventoryAgentNode(state: EmailStateType): Promise<EmailStateUpdate> {
  const result = await runToolAgent({
    systemPrompt: `You are an inventory and order-fulfilment specialist. Use tools to check real stock counts BEFORE making any claim about availability. Order changes are queued for human approval, not executed immediately.
${
  state.category === "both"
    ? "A billing specialist will handle refunds/credits afterwards: do NOT propose refunds. Reply with a draft email body covering the stock/order part only."
    : "When done, reply with ONLY the complete customer email body (no tool calls)."
}
${TONE_POLICY}`,
    userPrompt: `Customer: ${state.senderEmail}\nIntent: ${state.intent}\nEntities: ${JSON.stringify(state.entities)}\n\nEmail:\n${state.rawEmail}${revisionContext(state)}`,
    tools: inventoryTools,
    writeToolNames: inventoryWriteToolNames,
  });

  return { inventoryFindings: result.findings, inventoryActions: result.actions, draftResponse: result.draft };
}

const reviewSchema = z.object({
  approved: z.boolean().describe("true only if every factual claim matches the data and the tone policy is met"),
  feedback: z.string().describe("Specific, actionable corrections if rejected; brief confirmation if approved"),
});

/**
 * REFLECTION LOOP: the critic compares the draft with the ground-truth tool
 * output (balance, subscription status, stock count) and the tone policy.
 * On rejection it bumps `revisionCount`; the conditional edge in workflow.ts
 * sends the graph back to the specialist agent(s) until the draft is approved
 * or MAX_REVISIONS rewrites were used, after which a human takes over.
 */
export async function reflectionReviewerNode(state: EmailStateType): Promise<EmailStateUpdate> {
  const reviewer = makeModel().withStructuredOutput(reviewSchema, { method: "jsonSchema" });
  const actions = [...state.billingActions, ...state.inventoryActions];

  const verdict = await reviewer.invoke([
    new SystemMessage(
      `You are a strict QA reviewer for customer support emails. Reject the draft if:
1. Any number (balance, refund amount, stock count, price) or status (subscription, order) contradicts the ground-truth data below.
2. It promises an outcome not supported by the data or the pending actions.
3. It violates the tone policy.
Pending actions are executed only after human approval, so the email may describe them as planned/processed.

${TONE_POLICY}`,
    ),
    new HumanMessage(
      `Ground-truth data from tools:
${[...state.billingFindings, ...state.inventoryFindings].join("\n") || "(none)"}

Pending state-changing actions:
${actions.map((a) => a.description).join("\n") || "(none)"}

Draft email:
${state.draftResponse}`,
    ),
  ]);

  return {
    reflection: verdict,
    revisionCount: verdict.approved ? state.revisionCount : state.revisionCount + 1,
  };
}

/**
 * HUMAN-IN-THE-LOOP: `interrupt()` persists the graph state to the
 * checkpointer and halts the run. The caller receives the payload in the
 * `__interrupt__` field of the result. When the operator answers, the caller
 * invokes the graph again with `new Command({ resume: decision })` on the same
 * `thread_id`; LangGraph then RE-RUNS THIS NODE FROM THE TOP and `interrupt()`
 * returns the resume value instead of pausing. Therefore nothing with side
 * effects may appear before the `interrupt()` call.
 */
export function humanApprovalNode(state: EmailStateType): EmailStateUpdate {
  const request: ApprovalRequest = {
    proposedActions: [...state.billingActions, ...state.inventoryActions],
    draftResponse: state.draftResponse,
    senderEmail: state.senderEmail,
    reviewerNote: state.reflection?.approved
      ? "Approved by automated reviewer."
      : `Reviewer still had concerns after ${state.revisionCount} revision(s): ${state.reflection?.feedback ?? "n/a"}`,
    revisionsUsed: Math.min(state.revisionCount, MAX_REVISIONS),
  };

  const decision = interrupt<ApprovalRequest, HumanDecision>(request);

  return {
    humanDecision: decision,
    // Operator edits override the AI draft.
    draftResponse: decision.approved && decision.editedResponse ? decision.editedResponse : state.draftResponse,
  };
}

const allTools: StructuredToolInterface[] = [...billingTools, ...inventoryTools];

/** Executes the approved side effects, then simulates sending the email. */
export async function dispatchEmailNode(state: EmailStateType): Promise<EmailStateUpdate> {
  const executedActions: { toolName: string; result: string }[] = [];

  for (const action of [...state.inventoryActions, ...state.billingActions]) {
    const t = allTools.find((x) => x.name === action.toolName);
    const result = t ? String(await t.invoke(action.args)) : JSON.stringify({ error: "Unknown tool" });
    executedActions.push({ toolName: action.toolName, result });
  }

  console.log(`\n📧 [SIMULATED SEND] To: ${state.senderEmail}\n${"-".repeat(60)}\n${state.draftResponse}\n${"-".repeat(60)}`);

  return {
    dispatchResult: { executedActions, emailSent: true, sentTo: state.senderEmail },
  };
}
