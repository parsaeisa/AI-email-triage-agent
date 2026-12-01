# AI-email-triage-agent
A multi-agent customer support workflow built with LangGraph.js, TypeScript, and Claude, featuring intelligent routing, automated self-correction (reflection), and human-in-the-loop approval checkpoints.

## Workflow Architecture

```mermaid
flowchart TD
    START((START)) --> ingestEmail[ingestEmail]
    ingestEmail --> triageRouter[triageRouter]

    triageRouter -->|billing| billingAgent["billingAgent<br/>(RetryPolicy)"]
    triageRouter -->|inventory / both| inventoryAgent["inventoryAgent<br/>(RetryPolicy)"]

    inventoryAgent -->|category == both| billingAgent
    inventoryAgent -->|category == inventory| reflectionReviewer["reflectionReviewer<br/>(RetryPolicy)"]
    billingAgent --> reflectionReviewer

    reflectionReviewer -->|approved| humanApproval{humanApproval<br/>HITL Interrupt}
    reflectionReviewer -.->|needs revision| billingAgent
    reflectionReviewer -.->|needs revision| inventoryAgent

    humanApproval -->|approved| dispatchEmail[dispatchEmail]
    humanApproval -->|rejected| END((END))
    dispatchEmail --> END
```

## Run the project

1. Put your Anthropic key in the `.env` file.
2. Type `npm start`

Output example: 
```bash
Processing incoming email...

=== HUMAN APPROVAL REQUIRED ===
To: jane.doe@example.com
Reviewer: Reviewer still had concerns after 3 revision(s): Rejected: the sentence "Your Pro subscription is active, and you can use the credit toward it once it is in your balance" promises that account balance can be applied to the subscription. Nothing in the account data or the pending actions supports this, so it breaks the rule against unsupported promises. Remove it, or say only that the subscription is active and unaffected. Also drop "We will confirm when that has happened", or reword it, because no confirmation step is backed by the data. The rest is accurate: $59.99 total, pending order, stock 0, cancel and refund of $59.99 to balance, Pro plan active, and one apology. Revise and resubmit. (revisions used: 2)

Proposed state-changing actions:
  - process_refund_to_balance({"email":"jane.doe@example.com","amount":59.99,"reason":"Order ORD-1001 cancelled: Mechanical Keyboard K77 (SKU-KB-77) out of stock"})
  - reserve_or_cancel_order({"orderId":"ORD-1001","action":"cancel"})

Draft email:
------------------------------------------------------------
Hi Jane,

Thank you for getting in touch, and I'm sorry that your Mechanical Keyboard K77 is out of stock.

I checked your order and our inventory. Order ORD-1001 is for one keyboard (SKU-KB-77) with a total of $59.99. The order is still pending, and the keyboard is currently out of stock.

I have requested two actions, and both are waiting for approval from our team:
- Cancelling order ORD-1001.
- Refunding $59.99 to your account balance.

Neither action has been completed yet, so the order is not yet cancelled and the balance has not changed. Once they are approved, the $59.99 will be credited to your account balance. We will confirm when that has happened. Your Pro subscription is active, and you can use the credit toward it once it is in your balance.

Thank you for your patience.

Kind regards,
The Support Team
------------------------------------------------------------

Approve? [y]es / [n]o / [e]dit: e
Enter the replacement email on one line:
> As a compensation, we pay you 10$ more back.

📧 [SIMULATED SEND] To: jane.doe@example.com
------------------------------------------------------------
As a compensation, we pay you 10$ more back.
------------------------------------------------------------

Executed actions:
  - reserve_or_cancel_order: {"success":true,"orderId":"ORD-1001","status":"cancelled"}
  - process_refund_to_balance: {"success":true,"newBalance":72.49,"refunded":59.99,"reason":"Order ORD-1001 cancelled: Mechanical Keyboard K77 (SKU-KB-77) out of stock"}
Email sent: true
```

## Future Works

* Use `RedisServer` or `PostgresSaver` instead of `MemorySaver`. So if the electricity is off, we wouldn't loose the status of pending emails.
* Implement the input stream in an **even-driven** way. So in the presence of tons of new emails, the momery don't overflow.
* Move the UI from command line to something on web.
* Add edit option before approving an email.
* Connecting application to real email APIs.
* Security:
  * RBAC: Not all employees should be allowed to accept refunds over e.g. 100$.
  * Remove user's sesitive data.
  * Masking social security number or credit card numbers of users (GDPR).
* Monitoring:
  * Having eye on the number of tokens and their costs.
  * Connecting to `LangSmith` or `LangFuse`. Idk what they are.
  * Writing tests to make sure for example the `triageRouter` node does it's job properly.