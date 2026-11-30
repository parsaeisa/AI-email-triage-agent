/** In-memory stand-in for the billing and inventory databases. */

export interface Account {
  email: string;
  customerName: string;
  balance: number;
  subscription: { id: string; plan: string; status: "active" | "cancelled"; monthlyPrice: number };
}

export interface Order {
  orderId: string;
  customerEmail: string;
  sku: string;
  quantity: number;
  total: number;
  status: "pending" | "reserved" | "cancelled" | "shipped";
}

export const accounts = new Map<string, Account>([
  [
    "jane.doe@example.com",
    {
      email: "jane.doe@example.com",
      customerName: "Jane Doe",
      balance: 12.5,
      subscription: { id: "SUB-5001", plan: "Pro", status: "active", monthlyPrice: 19.99 },
    },
  ],
]);

export const orders = new Map<string, Order>([
  [
    "ORD-1001",
    {
      orderId: "ORD-1001",
      customerEmail: "jane.doe@example.com",
      sku: "SKU-KB-77",
      quantity: 1,
      total: 59.99,
      status: "pending",
    },
  ],
]);

export const stock = new Map<string, { name: string; quantity: number }>([
  ["SKU-KB-77", { name: "Mechanical Keyboard K77", quantity: 0 }],
  ["SKU-MS-12", { name: "Wireless Mouse M12", quantity: 42 }],
]);
