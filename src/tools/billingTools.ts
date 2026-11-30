import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { accounts, orders } from "./mockDb.js";

/** Read-only: safe to run immediately. */
export const getAccountAndSubscription = tool(
  async ({ email }: { email: string }): Promise<string> => {
    const acct = accounts.get(email.toLowerCase());
    if (!acct) return JSON.stringify({ error: `No account found for ${email}` });
    return JSON.stringify({
      email: acct.email,
      customerName: acct.customerName,
      balance: acct.balance,
      subscription: acct.subscription,
    });
  },
  {
    name: "get_account_and_subscription",
    description: "Look up a customer account balance and subscription status by email.",
    schema: z.object({ email: z.string().describe("Customer email address") }),
  },
);

/** Read-only helper so billing can verify an order amount before refunding. */
export const getOrderDetails = tool(
  async ({ orderId }: { orderId: string }): Promise<string> => {
    const order = orders.get(orderId);
    return JSON.stringify(order ?? { error: `No order ${orderId}` });
  },
  {
    name: "get_order_details",
    description: "Look up an order total, status and customer by order id.",
    schema: z.object({ orderId: z.string() }),
  },
);

/** STATE-CHANGING: deferred until human approval. */
export const processRefundToBalance = tool(
  async ({ email, amount, reason }: { email: string; amount: number; reason: string }): Promise<string> => {
    const acct = accounts.get(email.toLowerCase());
    if (!acct) return JSON.stringify({ error: `No account found for ${email}` });
    acct.balance = Math.round((acct.balance + amount) * 100) / 100;
    return JSON.stringify({ success: true, newBalance: acct.balance, refunded: amount, reason });
  },
  {
    name: "process_refund_to_balance",
    description: "Credit a refund amount to the customer account balance. State-changing.",
    schema: z.object({
      email: z.string(),
      amount: z.number().positive().describe("Refund amount in USD"),
      reason: z.string().describe("Short reason for the refund"),
    }),
  },
);

/** STATE-CHANGING: deferred until human approval. */
export const cancelSubscription = tool(
  async ({ email, reason }: { email: string; reason: string }): Promise<string> => {
    const acct = accounts.get(email.toLowerCase());
    if (!acct) return JSON.stringify({ error: `No account found for ${email}` });
    acct.subscription.status = "cancelled";
    return JSON.stringify({ success: true, subscriptionId: acct.subscription.id, status: "cancelled", reason });
  },
  {
    name: "cancel_subscription",
    description: "Cancel the customer subscription. State-changing.",
    schema: z.object({ email: z.string(), reason: z.string() }),
  },
);

export const billingTools = [getAccountAndSubscription, getOrderDetails, processRefundToBalance, cancelSubscription];
/** Billing tools that mutate data and therefore require human approval. */
export const billingWriteToolNames: readonly string[] = ["process_refund_to_balance", "cancel_subscription"];
