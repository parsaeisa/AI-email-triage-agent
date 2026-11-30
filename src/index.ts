import "dotenv/config";
import * as readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { Command, isInterrupted, INTERRUPT } from "@langchain/langgraph";

import { buildWorkflow } from "./graph/workflow.js";
import type { ApprovalRequest, HumanDecision } from "./types/state.js";

const SAMPLE_EMAIL = `From: jane.doe@example.com
Subject: Order ORD-1001 - out of stock, please refund

Hi,

I ordered the Mechanical Keyboard K77 (SKU-KB-77, order ORD-1001) for $59.99 but I just
got a notice that it is out of stock with no restock date. I would like to cancel the order
and have the money refunded to my account balance so I can use it on my Pro subscription.

Thanks,
Jane`;

async function askOperator(rl: readline.Interface, req: ApprovalRequest): Promise<HumanDecision> {
  console.log("\n=== HUMAN APPROVAL REQUIRED ===");
  console.log(`To: ${req.senderEmail}`);
  console.log(`Reviewer: ${req.reviewerNote} (revisions used: ${req.revisionsUsed})`);
  console.log("\nProposed state-changing actions:");
  if (req.proposedActions.length === 0) console.log("  (none)");
  for (const a of req.proposedActions) console.log(`  - ${a.description}`);
  console.log(`\nDraft email:\n${"-".repeat(60)}\n${req.draftResponse}\n${"-".repeat(60)}`);

  const answer = (await rl.question("\nApprove? [y]es / [n]o / [e]dit: ")).trim().toLowerCase();
  if (answer.startsWith("e")) {
    console.log("Enter the replacement email on one line:");
    const edited = (await rl.question("> ")).trim();
    return { approved: true, ...(edited ? { editedResponse: edited } : {}) };
  }
  return { approved: answer.startsWith("y") };
}

async function main(): Promise<void> {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY is not set. Copy .env.example to .env and fill it in.");
    process.exit(1);
  }

  const app = buildWorkflow();
  // thread_id identifies the checkpointed conversation; reuse it to resume.
  const config = { configurable: { thread_id: `email-${Date.now()}` } };
  const rl = readline.createInterface({ input: stdin, output: stdout });

  try {
    console.log("Processing incoming email...");
    // First run: executes until humanApprovalNode calls interrupt(), then returns.
    let result = await app.invoke({ rawEmail: SAMPLE_EMAIL }, config);

    // Loop in case the graph pauses more than once.
    while (isInterrupted(result)) {
      const request = result[INTERRUPT][0]?.value as ApprovalRequest;
      const decision = await askOperator(rl, request);
      // Resume the SAME thread: the checkpointer restores state and the
      // interrupt() call inside humanApprovalNode returns `decision`.
      result = await app.invoke(new Command({ resume: decision }), config);
    }

    if (result.dispatchResult) {
      console.log("\nExecuted actions:");
      for (const a of result.dispatchResult.executedActions) console.log(`  - ${a.toolName}: ${a.result}`);
      console.log("Email sent:", result.dispatchResult.emailSent);
    } else {
      console.log("\nRejected by operator: no actions executed, no email sent.");
    }
  } finally {
    rl.close();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
