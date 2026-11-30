import { END, MemorySaver, START, StateGraph, type RetryPolicy } from "@langchain/langgraph";
import "dotenv/config";
import {
  billingAgentNode,
  dispatchEmailNode,
  humanApprovalNode,
  ingestEmailNode,
  inventoryAgentNode,
  reflectionReviewerNode,
  triageRouterNode,
} from "../agents/nodes.js";
import { EmailState, MAX_REVISIONS, type EmailStateType } from "../types/state.js";

const toolNodeRetry: RetryPolicy = {
  maxAttempts: Number(process.env.TOOL_RETRY_MAX_ATTEMPTS ?? 3),
  initialInterval: Number(process.env.TOOL_RETRY_INITIAL_INTERVAL_MS ?? 1000),
  backoffFactor: Number(process.env.TOOL_RETRY_BACKOFF_FACTOR ?? 2),
};

const firstAgent = (s: EmailStateType): "billingAgent" | "inventoryAgent" =>
  s.category === "billing" ? "billingAgent" : "inventoryAgent";

const afterReflection = (s: EmailStateType): "humanApproval" | "billingAgent" | "inventoryAgent" => {
  if (s.reflection?.approved || s.revisionCount > MAX_REVISIONS) return "humanApproval";
  return firstAgent(s);
};

export function buildWorkflow() {
  const graph = new StateGraph(EmailState)
    .addNode("ingestEmail", ingestEmailNode)
    .addNode("triageRouter", triageRouterNode)
    .addNode("billingAgent", billingAgentNode, { retryPolicy: toolNodeRetry })
    .addNode("inventoryAgent", inventoryAgentNode, { retryPolicy: toolNodeRetry })
    .addNode("reflectionReviewer", reflectionReviewerNode, { retryPolicy: toolNodeRetry })
    .addNode("humanApproval", humanApprovalNode)
    // Dispatch performs non-idempotent side effects, so it deliberately has no retry policy.
    .addNode("dispatchEmail", dispatchEmailNode)

    .addEdge(START, "ingestEmail")
    .addEdge("ingestEmail", "triageRouter")
    .addConditionalEdges("triageRouter", firstAgent, ["billingAgent", "inventoryAgent"])
    // "both": inventory runs first, then hands over to billing.
    .addConditionalEdges(
      "inventoryAgent",
      (s: EmailStateType) => (s.category === "both" ? "billingAgent" : "reflectionReviewer"),
      ["billingAgent", "reflectionReviewer"],
    )
    .addEdge("billingAgent", "reflectionReviewer")
    .addConditionalEdges("reflectionReviewer", afterReflection, [
      "humanApproval",
      "billingAgent",
      "inventoryAgent",
    ])
    .addConditionalEdges(
      "humanApproval",
      (s: EmailStateType) => (s.humanDecision?.approved ? "dispatchEmail" : END),
      ["dispatchEmail", END],
    )
    .addEdge("dispatchEmail", END);

  // The checkpointer persists state after every step. It is what lets
  // interrupt() pause a run and lets us resume later on the same thread_id.
  // Swap MemorySaver for a durable saver (Postgres/SQLite) in production.
  return graph.compile({ checkpointer: new MemorySaver() });
}

export type EmailWorkflow = ReturnType<typeof buildWorkflow>;
