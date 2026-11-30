import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { orders, stock } from "./mockDb.js";

/** Read-only: safe to run immediately. */
export const checkInventoryStock = tool(
  async ({ sku }: { sku: string }): Promise<string> => {
    const item = stock.get(sku);
    if (!item) return JSON.stringify({ error: `Unknown SKU ${sku}` });
    return JSON.stringify({ sku, name: item.name, quantity: item.quantity, inStock: item.quantity > 0 });
  },
  {
    name: "check_inventory_stock",
    description: "Check current stock count for a SKU.",
    schema: z.object({ sku: z.string().describe("Product SKU, e.g. SKU-KB-77") }),
  },
);

/** STATE-CHANGING: deferred until human approval. */
export const reserveOrCancelOrder = tool(
  async ({ orderId, action }: { orderId: string; action: "reserve" | "cancel" }): Promise<string> => {
    const order = orders.get(orderId);
    if (!order) return JSON.stringify({ error: `No order ${orderId}` });
    if (action === "reserve") {
      const item = stock.get(order.sku);
      if (!item || item.quantity < order.quantity) {
        return JSON.stringify({ error: "Insufficient stock to reserve" });
      }
      item.quantity -= order.quantity;
      order.status = "reserved";
    } else {
      order.status = "cancelled";
    }
    return JSON.stringify({ success: true, orderId, status: order.status });
  },
  {
    name: "reserve_or_cancel_order",
    description: "Reserve stock for an order or cancel it. State-changing.",
    schema: z.object({ orderId: z.string(), action: z.enum(["reserve", "cancel"]) }),
  },
);

export const inventoryTools = [checkInventoryStock, reserveOrCancelOrder];
/** Inventory tools that mutate data and therefore require human approval. */
export const inventoryWriteToolNames: readonly string[] = ["reserve_or_cancel_order"];
