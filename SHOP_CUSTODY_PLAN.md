# Shop Custody & Full-Employee Handovers — Working Plan

> Status: **Phases 1-6 BUILT; §5.4 settled and full EN/FR i18n done 2026-09-23.**
> Migration 038 RUN on dev. Phase 7 (docs, QA, release) remains, and nothing
> has been exercised on a device or against a real branch yet.
> Written 2026-09-21 against `main` @ `84a13c5`.
> Sibling docs: `MULTI_SHOP_PLAN.md` (tenancy, holder scope, employment/branch
> rules), `EMPLOYEE_ROLES_PLAN.md` (the service catalogue and the three rules).
> Read §3.2 and §3.11 of the multi-shop plan before starting — this feature adds
> a third axis beside `(org_id, shop_id)` and `owner_id`, and getting the
> relationship between the three right is most of the work.

---

## 1. The problem

A **mini employee** is accountable today, and the mechanism is ownership: goods
physically move onto the mini's books as `CONSIGNED_IN` entries at an agreed
price, a `DebtorCredit` records what they owe, and a `MiniSettlement` closes the
cycle — cash in, unsold goods back. "What do you owe me" is arithmetic.

A **full employee** is accountable for nothing. They sell off the employer's
shelf, at the employer's branch, on the employer's books. Every row they touch
is indistinguishable from a row the owner touched, except for `actor_id`. If
stock or cash goes missing, there is no document that says whose hands it was
in.

We want the same accountability for a full employee — **without** moving
ownership, because the goods never stop being the owner's and the cost basis
must not change.

## 2. The shape of the change, in one sentence

A branch can appoint one full employee as the **custodian** of a named volume of
its stock; that volume is stamped with `custodian_id`, only the custodian and the
team they name may sell from it, and periodically the custodian **hands over** —
cash, unsold goods, expenses, and whatever their minis handed back to them.

## 3. Design decisions

### 3.1 Custody is a THIRD axis — not `owner_id`, and not a new tenancy key

The obvious idea is to make the custodian a *holder*, exactly like a mini:
`owner_id = custodian`, and `holderScope()` already does the isolation for free.

**This does not work, and the reason is worth recording.** `effectiveOwnerId` is
resolved once per request in `JwtAuthGuard` (`jwt-auth.guard.ts:99`):

```ts
effectiveOwnerId: tier === 'MINI_EMPLOYEE' ? user.id : employment.employerId,
```

A mini is their own holder because a mini does nothing else — they sell their
consigned lot and settle. A full employee is the *employer's* hands across the
whole app: they receive supplier stock, pay suppliers, collect from debtors,
record expenses, send consignments. Flipping `effectiveOwnerId` to themselves so
they could hold stock would orphan every one of those — their supplier debts,
their debtor credits and their cash would all move to books that do not exist.

So custody gets its own column:

- `inventory_entries.custodian_id` — nullable UUID. **Null means unassigned**:
  on the shelf, the owner's to sell or to issue. Non-null means this lot is in
  that person's hands.
- `owner_id` is untouched. The goods stay the employer's.
- `source` is untouched — a `SUPPLIER` lot issued into custody is still a
  `SUPPLIER` lot. **`unit_cost` carries over verbatim.**

That last point is the whole argument for a third axis. The mini's model
*changes the cost basis* (`unitCost` on a `CONSIGNED_IN` entry is the agreed
price — see business rule 1's mini exception). Custody must not: the owner's
profit on a sale their employee made is the real profit, at the real cost. A
custodian owes the **sale proceeds**, not an agreed price, so there is **no
`DebtorCredit` and no debt** anywhere in this feature.

### 3.2 Issuing a volume: `StockIssue`, accepted like a consignment

The user's requirement is "it is more accurate because the employee approves the
reception". So issuance is a two-step request, modelled on
`ConsignmentRequest` — but internal, so it never touches `DebtorCredit`.

```
[PENDING] → custodian accepts → [ACCEPTED]  (lots split, custodian_id stamped)
          → custodian rejects → [REJECTED]  (no side effects)
          → owner cancels     → [CANCELLED] (only while PENDING)
```

On accept, inside one transaction, for each item: pick source lots at the branch
with `custodian_id IS NULL` using the existing **SUPPLIER-first** priority
(business rule 2), decrement `quantity_remaining`, and create a **new
`InventoryEntry`** with the same `source`, `product_name`, `variant_id` and
`unit_cost`, `custodian_id` set, and `quantity_remaining` = the issued amount.
Record a `StockMovement` of a new type `CUSTODY_ISSUED`.

Splitting a lot rather than tracking custody in a side table keeps every existing
stock query correct by construction — a query that sums `quantity_remaining` at a
branch still gets the right total, whether or not it knows custody exists.

**Appointment sweep.** The first message asked for the custodian to take over
"the shop existing stock". So appointing a custodian offers an *opening issue*
that names every unassigned lot at the branch at once. It is the same
`StockIssue` flow with every line pre-filled — not a separate mechanism.

### 3.3 The appointment and the cycle are two different things

- **`StockCustody`** — the appointment. One row per (branch, custodian), long
  lived, status `OPEN` / `CLOSED`. This is "Jean is the man in charge at Goma".
- **`CustodyHandover`** — one settlement period inside that appointment. The
  owner closes it whenever they like: a day, two days, a week, a month. Status
  `PENDING` / `APPROVED` / `REJECTED`, mirroring `MiniSettlementStatus`.

Keeping them separate is what makes "end of the day or two or a week, or a
month" work without re-issuing the whole volume every time. Goods that were not
sold simply stay in custody across the boundary; only cash and declared returns
move at a handover.

**At most one `OPEN` custody per branch**, enforced by a partial unique index in
the same style as `UQ_shops_one_default_per_org`:

```sql
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_custody_one_open_per_shop"
  ON "stock_custodies" ("shop_id") WHERE "status" = 'OPEN';
```

### 3.4 The team, and who may touch the stock

Today's `mini_team_members` is **record-only** — a name and a phone number,
written down after the fact, referenced by nothing in the ledger. What is wanted
here is different and new: a team of **real app users** who sell.

`custody_team_members`: `(custody_id, user_id, added_by_id, added_at,
removed_at)`. A member is the owner, a full employee, or a mini employee of the
same organization, at the same branch.

**The access rule.** At a branch with an `OPEN` custody, an actor may sell from —
or adjust — custodian-stamped stock only if they are the custodian, on the team,
or the owner. Anyone else is refused. This is a genuinely new enforcement point;
it belongs in `SalesService`/`InventoryService` beside the existing holder
checks, not in a guard, because it depends on which lot is being deducted.

Unassigned lots (`custodian_id IS NULL`) stay under today's rules. A branch with
no open custody behaves exactly as it does now — which is what keeps every
existing install working.

### 3.5 Team sales are approved in batch, and approval is an ATTESTATION

Every sale by a team member must be approved by the custodian. Two things are
settled:

1. **The owner's own sales are auto-approved.** He cannot cheat himself. They
   land `APPROVED` with `approved_by_id = owner`, no queue, no click.
2. **Everyone else's are approved in batch** by the custodian, with a warning
   that makes them state they actually reviewed the list.

The sharp decision is **what approval gates**. Approval does *not* gate the
ledger. A sale deducts stock and books cash the moment it happens, because the
goods physically left and the money physically arrived — a queue of unapproved
sales that do not count would make the shop's cash position wrong all day and
would fight business rule 9's careful `rejected_at IS NULL` filters on every
money query.

Instead: **approval gates the handover close.** A `CustodyHandover` cannot be
submitted while any sale in its period is still `PENDING`. The custodian must
approve each one or reject it — and *rejection is not a new concept*: it is the
existing `POST /sales/:id/reject` (business rule 9), which already restores the
stock, keeps the row, stamps a reason, and is already safe to replay from the
offline queue. That reuse is the best thing about this design; there is no
second void path to build or to remember to filter.

`sale_transactions` gains `approval_status` (`AUTO` / `PENDING` / `APPROVED`),
`approved_at`, `approved_by_id`, and `custody_id` (nullable — which custody
period the sale belongs to).

**The warning.** `POST /custody/:id/approve-sales` takes an explicit
`{ reviewed: true }` and the count the client believes it is approving; a
mismatch is a `409`, so a batch that grew since the list was rendered cannot be
waved through. The UI shows lines, quantities and the total, and the confirm
button is disabled until the checkbox is ticked.

### 3.6 Minis roll up into their custodian

Today a mini's consignment comes off the employer's stock and their
`MiniSettlement` returns cash and goods to the employer. Under an open custody,
both ends move one level down:

- A consignment created by the custodian sources from **their** lots
  (`custodian_id = custodian`). `ConsignmentRequest` gains `custody_id`.
- On `MiniSettlement.approve`, when the settlement's consignments carry a
  `custody_id`, the returned goods re-stock into **that custody** (the new entry
  is created with `custodian_id` set) and the cash is credited to that custody's
  open handover rather than straight to the owner's till.

This is exactly "+ money, + products in the current to-handover items". The
custodian's open handover therefore accrues from three places: their own team's
sales, their minis' approved handovers, and manual adjustments.

**And pending minis must be visible.** The custodian's page shows goods still out
with a mini whose handover has not landed — "not sold, not returned, still out
there". Without it the custodian looks short at close through no fault of theirs.
`MiniSettlementsService.unsoldStock` already computes very nearly this shape for
the owner; it gets a custody-scoped sibling.

### 3.7 What the custodian sees, and what the owner sees

- **Owner** — today's dashboard, unchanged, whole business, all branches.
- **Custodian** — statistics computed over **their volume only**: what they
  received, what was sold from it, what remains, what is out with minis, what
  they have spent, what they owe. Not the branch's other numbers, not the
  business's.

Mechanically the custodian's figures are the existing per-branch queries with
`custodian_id = me` added — which is why §3.1's column beats a side table.

### 3.8 Shortages are typed by hand, by the owner, at approval

Explicitly requested: "if there is missing money or items, can be added manually
in that handover and manually calculated and values entered."

So the app does **not** try to be clever. `custody_handover_adjustments`:

| column | meaning |
|---|---|
| `kind` | `CASH_SHORT` / `CASH_OVER` / `ITEM_MISSING` / `ITEM_FOUND` / `OTHER` |
| `amount_fc` | signed, FC, nullable for pure item lines |
| `product_name`, `variant_label`, `quantity` | nullable — set on item lines |
| `note` | free text, required |
| `created_by_id` | the owner or approver who typed it |

Item lines produce a typed `StockMovement` on approval via the existing
`POST /inventory/:entryId/adjust` machinery, so a shortage lands in the stock
ledger the same way a damage or recount does. Cash lines are display + the
handover's net; they never silently move the business's cash position.

### 3.9 Money is FC at locked rates

The handover's cash figures follow `MiniSettlement.cashAmountFc`: computed in FC
at the rate locked per sale, not re-converted at read time. Re-converting at
today's rate would make a rate movement between open and close look like a
shortage, and §3.8's manual lines would then be used to paper over an arithmetic
bug. Expenses inside the period keep the existing System-Rate / Market-Rate split
described in CLAUDE.md's currency model.

> **Refinement, 2026-09-22 — "locked per sale" is only half available here.**
> `usd_to_fc_rate_snapshot` exists on a lot *only* for a mini's `CONSIGNED_IN`
> stock; owner and full-employee lots carry none, and a custody lot is copied
> from `SUPPLIER`/`PERSONAL`, so it inherits null. There is no per-sale locked
> rate to use for most custody sales.
>
> What the implementation does: `sale.usdToFcRateSnapshot ?? systemRate`, where
> `systemRate` is read **once, at submit time**, and the resulting figures are
> written onto the handover and never re-derived. That delivers the property
> this section actually needs — a rate move after submission cannot turn into an
> apparent shortage — without inventing a per-sale snapshot that the schema does
> not carry. If custody sales ever need true per-sale locking, that is a column
> on `sale_transactions`, not a change here.

### 3.10 Late offline sales and post-close rejections

The mobile offline queue can replay a sale days after it happened, and rule 9
lets a sale be rejected after the fact. Both can land after a handover is sealed.

- Sales bucket into a handover by **server `created_at`**, not by the client's
  timestamp. A sale that replays after close falls into the **next** period and
  is flagged on it as carried-in, with its original date shown. Reopening a
  sealed handover is not supported.
- A custodian may reject a sale only inside their own open period — the same
  bound `MiniSettlementsService` already puts on a mini. After close, only the
  owner can, and it lands as a §3.8 adjustment on the next handover rather than
  rewriting a sealed one.
- Rejections inside the period are snapshotted onto the handover exactly as
  `mini_settlements.rejected_lines` does, and printed with no amount beside them.

### 3.11 Appointment and branch mobility

The original ask: one full employee is active at a shop and cannot be appointed
elsewhere; another is available to be appointed to any branch.

**Decided 2026-09-22: emergent, not a new employee type.** Holding an `OPEN`
custody locks you to that branch — `PATCH /employments/:id/transfer` is refused
with `409` while custody is open, which is the same rule that already refuses a
transfer during an open mini handover cycle (`MULTI_SHOP_PLAN.md` §3.11.3). A
full employee with no custody is "available" by definition and can be transferred
today. No schema change, no second concept.

The alternative reading — a genuine roaming employee the owner re-points with
no accept step — was considered and **rejected**: it needs
`employments.assignment_mode` and a carve-out in the guard's "you are assigned to
a different branch" `403`, and it buys nothing that the emergent rule does not
already give. No schema change was made for it, and none should be added later
without revisiting this paragraph.

### 3.12 Services and gating

Two new keys in `service-catalog.ts` (add to the `ServiceKey` union *and*
`DEFINITIONS`, then EN/FR labels under `roles.svc` in both clients):

| key | group | tiers | notes |
|---|---|---|---|
| `custody.manage` | STOCK | `OWNER_ONLY` | appoint a custodian, issue a volume, close and approve a handover |
| `custody.hold` | STOCK | `['FULL_EMPLOYEE']` | be a custodian: accept an issue, manage the team, approve team sales, submit a handover |

`custody.hold` is **not** mandatory for `FULL_EMPLOYEE` — unlike
`handovers.mini`, which is mandatory because it is the only way an employer gets
their goods back. Custody is opt-in: an employer who never appoints anyone is
unaffected.

Approving a custodian's handover reuses `handovers.approve`, plus **a hard block
on approving your own** — service-level, not UI-level.

### 3.13 Tenancy checklist

Every new table carries `org_id` + `shop_id` NOT NULL with the composite FK
`(shop_id, org_id) → shops(id, org_id)`; writes go through `writeScope(ctx)`,
reads through `readScope(ctx)`. `custodian_id` is **not** a tenancy key and must
never be used as one — it sits beside `owner_id` on `inventory_entries`, which
means `holderScope()` still applies and custody narrows *within* it. Register new
entities in **both** `app.module.ts` and `database/database.config.ts`. After the
migration, `grep '"owner_id"'` and `grep '"custodian_id"'` across raw SQL.

## 4. Phases

### Phase 1 — Schema (`feat/step-1-custody-schema`) — **DONE 2026-09-22**

Migration `1000000000038-AddStockCustody.ts`, written idempotently.

New entities in `apps/api/src/entities/`:
`stock-custody.entity.ts`, `stock-issue.entity.ts`, `stock-issue-item.entity.ts`,
`custody-team-member.entity.ts`, `custody-handover.entity.ts`,
`custody-handover-item.entity.ts`, `custody-handover-adjustment.entity.ts`.

Altered: `inventory_entries.custodian_id`; `sale_transactions.custody_id`,
`approval_status`, `approved_at`, `approved_by_id`;
`consignment_requests.custody_id`. New `StockMovementType` values
`CUSTODY_ISSUED`, `CUSTODY_RETURNED`.

Backfill: every existing sale gets `approval_status = 'AUTO'` so no historical row
ever appears in an approval queue.

### Phase 2 — Custody module, API (`feat/step-2-custody-module`) — **DONE 2026-09-22**

`apps/api/src/custody/` — appointment, issue/accept, team, sale approval.

```
POST   /custody                       appoint a custodian at this branch
GET    /custody/current               the branch's open custody (owner view)
GET    /custody/mine                  my custody + my volume stats (custodian)
PATCH  /custody/:id/close             end the appointment (requires a settled handover)
POST   /custody/:id/issues            issue a volume  (body: items[] | { allUnassigned: true })
PATCH  /custody/issues/:id/accept     custodian accepts
PATCH  /custody/issues/:id/reject
PATCH  /custody/issues/:id/cancel
GET    /custody/:id/team
POST   /custody/:id/team              add a user
DELETE /custody/team/:memberId
GET    /custody/mine/pending-sales    the approval queue
POST   /custody/mine/approve-sales    { saleIds[], expectedCount, reviewed: true }
```

Specs (`custody/custody.service.spec.ts`, 16 tests): a non-team member cannot
deduct custodian stock; an issue accept preserves `unit_cost` and moves rather
than duplicates the quantity; both movement legs are recorded; the owner's and
custodian's own sales stamp AUTO while a team member's stamps PENDING; a second
custodian at one branch is refused; `expectedCount` refuses a grown batch.

**Route order in `custody.controller.ts` is load-bearing.** Express matches in
declaration order, so every literal-segment route (`current`, `mine`, `issues`,
`team`) is declared before the `:id` routes. With `GET /custody/:id/issues`
first, `GET /custody/mine/issues` matched it with `id = "mine"` and died on the
UUID pipe — caught by reading the boot-time route dump, not by any test.

### Phase 3 — Handovers (`feat/step-3-custody-handovers`) — **DONE 2026-09-22**

```
GET    /custody/mine/handover-preview  what I would owe if I closed now
POST   /custody/handovers              custodian submits (cash, returns, notes)
GET    /custody/handovers              owner list; ?custodianId= ?shopId= ?status=
GET    /custody/handovers/:id
POST   /custody/handovers/:id/adjustments   owner types a shortage/overage
DELETE /custody/handovers/adjustments/:id
PATCH  /custody/handovers/:id/approve
PATCH  /custody/handovers/:id/reject
```

Approve, in one transaction: re-stock declared returns onto the unassigned
shelf, apply item adjustments as typed stock movements, seal the snapshot lines,
and close the period.

Blocks: unapproved sales in the period; self-approval; an archived branch.

> **Correction, 2026-09-22 — a handover books NO cash.** This phase was written
> as "book the cash, …", copying the mini flow. That is wrong here and would
> have double-counted every franc the business took.
>
> A mini's handover books cash on approval because a mini's sales sit on the
> *mini's* books until they settle. A custodian's sales are on the employer's
> books at the employer's branch from the moment they happen — §3.5 already
> established that approval is not a ledger gate, so the money counted towards
> the branch's cash position when the sale was recorded. Booking it again at
> handover would count it twice.
>
> So a handover is a **reconciliation document, not a ledger entry**. It states
> what the books expect back, records what was handed over, and carries the
> owner's hand-written lines for the difference. Its only ledger effects are
> stock ones: returned goods and item adjustments. This is consistent with what
> §3.8 already said about cash lines never moving the branch's cash position —
> the phase description simply had not caught up.

**Returns go to the unassigned shelf, not back into custody.** A new
`InventoryEntry` with `custodian_id = NULL` mirroring the custody lot, at the
same `unit_cost`, so the goods re-enter at what they left with. Handing back
*into* custody would be a no-op that only churned rows.

**A REJECTED handover does not move the period line.** `periodStartFor` reads
the last **APPROVED** handover's `periodEnd`, falling back to the appointment.
A period that was refused was never settled, so it is still open and gets
submitted again whole.

### Phase 4 — Mini roll-up (`feat/step-4-mini-rollup`) — **DONE 2026-09-22**

`custody_id` threaded through consignment creation; `MiniSettlement.approve`
re-stocks into the custody when present; the custodian's pending-mini view.

> **The cash is computed, not credited.** The phase was written as "re-stocks
> **and credits** into the custody". Crediting would mean mutating a custodian's
> open handover at mini-approval time — but there is no open handover row to
> mutate: a `CustodyHandover` is created at submit, not carried open. So the
> roll-up is **queried at preview/submit** (approved mini settlements in the
> period whose consignments carry this `custody_id`) and sealed like every other
> figure. That fits the Phase 3 design instead of fighting it, and it kept the
> change to `mini-settlements.service.ts` down to **stock only**.
>
> The mini's own cash booking is untouched: the business still receives the
> money as a `DEBTOR_TO_OWNER` payment exactly as before. The roll-up records
> *who is holding it* — the custodian — which is a different question from
> whether the business has it.

**The link is the consignment, not the person.** `custodyForMini` reads the most
recent ACCEPTED consignment carrying a `custody_id`, because a mini can be
supplied by the owner one week and a custodian the next. The goods remember
where they came from; the person does not.

**`create` and `confirm` had to be aligned.** Give-time availability
(`countAvailableStock` / `getStockEntriesSorted`) and confirm-time deduction now
take the same `custodianId` filter. Without that a custodian could pass the
availability check against the whole branch and then fail on acceptance, because
only confirm knew about custody.

Everywhere custody does not apply the filter is `IsNull()` — which every row
predating this feature carries — so the queries are unchanged for them.

Specs: `custody/mini-rollup.spec.ts` (8 tests) covers cash rolling up, units
returned, the pre-snapshot FC fallback, a pending mini being reported but not
charged, an out-of-period approval being ignored, and the backward-compatible
"this custodian supplied no mini" case.

### Phase 5 — Dashboard (`feat/step-5-custody-dashboard`) — **BUILT 2026-09-22**

`/custody` (appoint, issue, team) and `/handovers` with a **full-employee tab**
beside the mini one, filterable by employee, branch and status; the handover
detail with the manual-adjustment editor and a print view. `lib/nav-services.ts`
entries; `RouteGuard` inherits. Remember the styling rules — `globals.css` tokens
and `.btn`/`.card`, never shadcn classes, never a brand hex.

### Phase 6 — Mobile (`feat/step-6-custody-mobile`) — **BUILT 2026-09-22, device QA pending**

The custodian's screens: my volume, accept an issue, the approval queue with the
warning, my team, submit a handover, my stats. `use-require-service.ts` on
`custody.hold`. Offline rows stamp `custody_id` at enqueue.

### Phase 7 — Docs, QA, release

CLAUDE.md gains a "Shop Custody" section and a business rule; `apps/mobile/CLAUDE.md`
gains the custodian screens; a QA matrix in the shape of `MULTI_SHOP_TEST_GUIDE.md`.

## 5. Open questions to settle before Phase 2

### 5.1 Roaming employees — ~~emergent, or a real flag?~~ **SETTLED 2026-09-22**

Emergent. An open custody locks you to the branch; no custody means you are
transferable by today's rules. No `assignment_mode` column, no guard carve-out —
see §3.11 for the full reasoning.

### 5.2 Does the handover net against salary?

A full employee has `monthly_pay` and a `salary_payments` history. Does the
handover show "you owe 400,000 FC, we owe you 120,000 FC salary, net 280,000"?
Recommendation: **no** — keep the two ledgers apart and show the salary figure
beside the handover as information only. Netting means a handover approval writes
a salary payment, which entangles payroll with stock reconciliation and makes both
harder to audit.

### 5.3 Can a branch run several custodians at once?

§3.3 says one open custody per branch, enforced by index. That is the simple,
defensible rule — one man in charge, one set of books to check. If a large branch
needs two custodians with separate volumes, the index has to go and "the branch's
unassigned stock" stops being a single meaningful number. Recommendation: ship
with one; revisit only if a real shop asks.

### 5.4 ~~What happens to a custodian's volume when they quit?~~ **SETTLED 2026-09-23**

Terminating an employment with an open custody is refused with
`409 { code: 'OPEN_CUSTODY' }`, on **both** ends of the handshake: at
`requestTermination`, so the answer arrives before either party thinks the
matter is settled, and again at `approveTermination`, in case a custody was
opened during the notice period. It blocks the employee quitting as well as the
employer firing — you cannot walk away holding the goods, and you cannot be
walked off while holding them either.

The code matters more than the sentence: the message arrives translated, so a
client matching on the English text works in English and silently stops working
in French. Same reasoning as `SHOP_REQUIRED` and the account-deletion blocks.

Account deletion needs no separate check — it already refuses on
`ACTIVE_EMPLOYMENT`, and a custody cannot outlive the employment now that
termination is blocked.

**One gap left open deliberately:** transferring ownership of the business
auto-terminates the new owner's employment without going through this handshake
(`MULTI_SHOP_PLAN.md` §3.12). A custodian who becomes the owner would keep an
open custody — over stock that is now their own, so nothing is stranded. Noted
rather than fixed.

Pinned by `custody/termination-block.spec.ts` (6 tests).

## 6. Rollback

Phases 1–4 are additive: every new column is nullable, every new table is new,
and `custodian_id IS NULL` reproduces today's behaviour exactly. A branch that
never appoints a custodian is byte-for-byte unaffected. Reverting means closing
open custodies (which issues the volume back to unassigned) and dropping the
tables; the `sale_transactions` approval columns can be left in place harmlessly
since `AUTO` is the backfilled default.
