# Multi-Shop (Branches) — Working Plan

> Status: **Phases 1–4 complete; Phase 5 (dashboard) largely done** (2026-09-12).
> Phase 6 (mobile) and 7 (docs/QA) remain. Written 2026-09-10 against `main` @ `d8b4608`.
> Sibling docs: `PERSONA_SWITCHING_PLAN.md`, `EMPLOYEE_ROLES_PLAN.md` — this
> feature reuses both of their mechanisms almost exactly, so read at least the
> "three rules" section of the roles plan before starting.
>
> **Revision, 2026-09-10:** an earlier draft argued against an `organizations`
> table. That was reversed — see §3.10, which records both the argument and why
> it did not survive. The reversal is kept in the document rather than edited
> away, because the reasoning is the useful part.
>
> **Revision, 2026-09-11 (consistency pass):** four statements had survived the
> §3.11.4 revision and still granted past-branch access; they are corrected in
> §3.5, Phase 5 and the QA matrix. §3.5 rule 2 said a mini resolves to their own
> shop, which contradicted the §3.14 backfill and would have shown every mini an
> empty inventory — now stated as the employer's org and the employment's shop,
> with the reasoning. Sizing counts were re-measured against `main` (they were
> low: 524 `ownerId` references, not 455). §3.4 gained the `pg_constraint`
> lookup for the two unique constraints that have no name in the entity, §3.11.5
> is marked as gating Phase 3, and §6's reversibility claim gained its ownership-
> transfer caveat.

---

## 1. The problem

Today the whole system has exactly one scope: **the user**. `owner_id` on a row
*is* the tenant boundary. One account = one set of books = one shop. A merchant
who opens a second branch has three bad options: a second account (no
consolidated view, no shared employees, separate login), one mixed account (stock
and cash from two locations pooled into one meaningless number), or a spreadsheet.

We want: **one account, many shops.** Each shop is a branch with its own address
and details, its own employees, its own stock, its own cash position and its own
metrics — and the owner can look at one shop or at all of them.

## 2. The shape of the change, in one sentence

Everywhere the codebase means "this user's books" it must come to mean
"this business's books **at this shop**" — which is a `shop_id` column beside every
existing `owner_id`, a `shopId` on `ActorContext`, and an `X-Shop-Id` header that
works exactly the way `X-Acting-As` already does.

That framing matters because it makes the change mechanical rather than
architectural. There is no new tenancy model to design; there is one more
dimension on the one we already have.

### Sizing

| | count |
|---|---|
| API controllers | 23 |
| API services | 23 |
| `effectiveOwnerId` references | 136 |
| `ownerId` references (API) | 524 |
| Entities gaining `shop_id` | 19 |
| New entities | 2 (`Organization`, `Shop`) |
| New migration | `1000000000032-AddShops.ts` |

This is a large but shallow change. The risk is not difficulty, it is **missing a
query** — a forgotten filter silently pools two branches' figures, which is worse
than an error because nobody notices.

---

## 3. Design decisions

### 3.1 A shop belongs to an organization; a user is not a shop

New `shops` table with `org_id → organizations.id` (see §3.10 for why the
organization exists). The `User` stays the account and the login; the
`Organization` is the business; the `Shop` is the books. Every account gets an
organization and a default shop the moment it exists, so **there is no such thing
as a user without a shop** — which is what lets every backfill and every fallback
be total.

```ts
// apps/api/src/entities/shop.entity.ts
@Entity('shops')
@Unique('UQ_shops_org_name', ['orgId', 'name'])
export class Shop {
  id: string;                     // uuid
  orgId: string;                  // organizations.id, CASCADE
  name: string;                   // "Main Shop" seeded; merchant renames later
  address: string | null;
  phone: string | null;
  city: string | null;
  note: string | null;
  receiptHeader: string | null;   // printed above the receipt body
  receiptFooter: string | null;
  isDefault: boolean;             // exactly one true per org (partial unique idx)
  archivedAt: Date | null;        // closed branch: readable, not writable
  createdAt: Date;
  updatedAt: Date;
}
```

`isDefault` gets a **partial unique index** on `(org_id) WHERE is_default`, not
just a boolean, so the invariant "exactly one default per organization" is held
by the database rather than by discipline. Every unheadered request depends on it resolving to
exactly one row.

`archivedAt` rather than delete. A closed branch still owns years of sales; the
rule is *readable forever, writable never*, mirroring how sale rejection keeps
rows instead of dropping them (business rule 9).

### 3.2 The rule: `(org_id, shop_id)` REPLACES `owner_id`

> **Revised 2026-09-10.** An earlier draft kept `owner_id` and added `shop_id`
> beside it, arguing `org_id` on data tables was redundant because a shop implies
> its org. That was correct normalisation and wrong engineering — see §3.10.

Every table that today says "whose books is this" with `owner_id` comes to say it
with **two** columns instead:

```
owner_id  →  org_id + shop_id
```

`owner_id` is **dropped**, not kept alongside. It is the column that makes an
ownership transfer expensive and that goes stale the moment one happens (§3.12);
keeping it as a vestige would leave something that looks authoritative and is
not. Exactly **17 tables** carry `owner_id` today — verified against
`entities/*.entity.ts` — and all 17 are in scope.

**Tables gaining `org_id` + `shop_id` (19):**

| Group | Tables |
|---|---|
| Stock | `inventory_entries`, `stock_movements`, `product_groups`, `product_variants`, `product_prices`, `quantity_discounts` |
| Sales & money | `sale_transactions`, `expenses`, `withdrawals`, `payments`, `external_transactions` |
| Network | `supplier_debts`, `debtor_credits`, `external_contacts` |
| People | `employments`, `salary_payments`, `mini_expenses`, `mini_settlements`, `mini_team_members` |

`payments` and the `employer_id` pair (`employments`, `salary_payments`) have no
`owner_id` to drop — they simply gain both columns. `employer_id` **stays** on
those two: it is a person, not a tenancy key, and the roles system reads it.

**`employee_roles` gets `org_id` only, no `shop_id`.** A role is a permission
template belonging to the business and reusable at every branch (§3.11). Giving
it a shop would force the merchant to recreate "Cashier" once per branch.

**Counterparty columns are untouched.** `supplier_user_id`, `debtor_user_id`,
`actor_id`, `employee_id`, `paid_by_user_id`, `paid_to_user_id` all point at
people, not at books. They keep pointing at people. This distinction —
**tenancy keys vs. person keys** — is the one to hold in your head while doing
Phase 4; `owner_id` was doing both jobs and that is precisely why it was
confusing.

**Still not scoped at all:** `users` (the account is the person), `exchange_rates`
(a global fact about the world, see §3.10), and child rows always loaded through
a parent (`consignment_items`, `mini_settlement_items`).

#### The invariant, enforced by the database

`org_id` and `shop_id` on the same row must never disagree. A row saying
`org_id = A` with a `shop_id` belonging to org B is corruption, and the kind that
is invisible until a rollup silently includes someone else's branch.

Do not leave that to application discipline. PostgreSQL enforces it with a
composite foreign key:

```sql
-- once, on the parent
ALTER TABLE shops ADD CONSTRAINT UQ_shops_id_org UNIQUE (id, org_id);

-- on every one of the 19
ALTER TABLE inventory_entries
  ADD CONSTRAINT FK_inventory_entries_shop_org
  FOREIGN KEY (shop_id, org_id) REFERENCES shops (id, org_id);
```

The `UNIQUE (id, org_id)` looks redundant next to the primary key — it is, and
it is required, because a composite FK needs a matching unique constraint to
reference. That redundant index is the entire price of making the denormalisation
safe rather than a drift risk, and it is worth paying.

### 3.3 Consignments cross the boundary, so they name two businesses

`consignment_requests` has `supplier_id` and `debtor_id` (both users) and no
`owner_id`, so the §3.2 replacement does not apply. Instead it carries **a full
tenancy pair per side**:

| Column | Null? | Set when |
|---|---|---|
| `supplier_org_id` | not null | creation |
| `supplier_shop_id` | not null | creation |
| `debtor_org_id` | **null** | confirm |
| `debtor_shop_id` | **null** | confirm |

Both pairs, not just the shops. Anything less would make this the one table where
the rollup could not be expressed the same way as everywhere else:

```
outgoing, this branch    supplier_org_id = :org AND supplier_shop_id = :shop
outgoing, all branches    supplier_org_id = :org
incoming, this branch    debtor_org_id   = :org AND debtor_shop_id   = :shop
incoming, all branches    debtor_org_id   = :org
```

Both pairs get the §3.2 composite FK, `(shop_id, org_id) → shops(id, org_id)`.
That is what stops a request naming one business and the other business's
branch — a corruption that would otherwise be invisible until it appeared in
someone else's consignment inbox.

Nullable-until-confirm on the debtor side is not laziness: business rule 7 says
stock only moves on confirmation, and the receiving merchant is the only one who
knows which of *their* branches the goods are actually arriving at. The confirm
endpoint takes an optional `shopId` (its org is derived, never trusted from the
client), defaulting to the debtor's default shop — so single-shop merchants' flow
stays byte-identical to today.

Same treatment for the mini-employee consignment path: the `CONSIGNED_IN` lot
lands on the mini's books, while the settlement returns to the **employment's**
shop.

### 3.4 Unique constraints must gain `shop_id` — this breaks business rule 3

Four constraints currently encode "one per owner" and must become "one per owner
per shop", or two branches cannot both stock the same product:

| Constraint | Today | Becomes |
|---|---|---|
| `UQ_product_prices_owner_product` | `(owner_id, product_name)` | `+ shop_id` |
| `UQ_product_groups_owner_name` | `(owner_id, name)` | `+ shop_id` |
| `supplier_debts` unique | `(owner_id, supplier_user_id)` | `+ shop_id` |
| `debtor_credits` unique | `(owner_id, debtor_user_id)` | `+ shop_id` |

The last two are a real product decision, not just a schema one: **a debt is
per-branch.** If branch A owes a supplier $200 and branch B owes the same
supplier $300, those are two rows, and branch A's cash position must not show
branch B's liability. The alternative — one debt per owner across branches —
sounds tidier but makes per-branch reconciliation impossible, which is the entire
point of the feature. Business rule 3 in `CLAUDE.md` must be rewritten to say
`(ownerId, shopId, supplierUserId)`.

`UQ_product_variants_group_label` stays as-is — `group_id` already implies a shop.

**Two of the four have no name in the entity.** `supplier_debts` and
`debtor_credits` declare bare `@Unique(['ownerId', 'supplierUserId'])` /
`@Unique(['ownerId', 'debtorUserId'])`, so what exists in Postgres is a
TypeORM-generated hash (`UQ_<hash>`), not the readable name the table above
implies. Migration 032 must look the name up rather than guess it:

```sql
SELECT conname FROM pg_constraint
 WHERE conrelid = 'supplier_debts'::regclass AND contype = 'u';
```

Drop by the discovered name and recreate **with** an explicit name, so the next
migration to touch these does not face the same problem.

### 3.5 Request scoping: `X-Shop-Id`, resolved in `JwtAuthGuard`

`X-Acting-As` already proves this pattern works: a header, read in
`JwtAuthGuard.canActivate`, folded into `ActorContext`, with an absent header
preserving legacy behaviour for clients that have not shipped yet. Copy it.

```ts
// common/types/actor-context.ts — additions
export interface ActorContext {
  actorId: string;
  effectiveOwnerId: string;
  tier: ActorTier;
  services: ReadonlySet<ServiceKey>;
  employment: Employment | null;

  /** The organization these books belong to. Resolved once here, never queried on. */
  orgId: string;
  /** The single shop this request reads and writes. Null only when scope==='all'. */
  shopId: string | null;
  /** Shops to offer in the UI switcher. NOT a query input (§3.10). */
  visibleShopIds: readonly string[];
  /** 'one' → shopId is set. 'all' → cross-shop READ, writes refused. */
  shopScope: 'one' | 'all';
}
```

Resolution order in the guard, after the persona block:

1. **Employee (`FULL_EMPLOYEE`)** → shop is `employment.shopId`. The header is
   *validated against it*, not trusted: a mismatch is a `403`, not a silent
   override. An employee is hired into a branch and cannot step out of it.
   There is no past-branch access: §3.11.4 scopes an employee to the shop they
   currently hold, and a transfer (§3.11.3) moves that scope with them.
2. **Mini (`MINI_EMPLOYEE`)** → the **employer's** org and the employment's
   shop — *not* the mini's own.

   This follows from §3.14 rather than from `effectiveOwnerId`. A mini's
   `CONSIGNED_IN` lots and everything derived from them are backfilled to the
   employer's organization, so a context built from the mini's own org would
   filter those rows out and show an empty inventory and a "nothing to hand
   over" handover screen — the exact failure §3.14 exists to prevent. Their
   `effectiveOwnerId` stays themselves (the lots sit on their books and business
   rule 7 is unchanged); it is the *tenancy pair* that belongs to the employer.
   A mini can never act as `self` (CLAUDE.md: they always resolve to
   `MINI_EMPLOYEE`), so there is no second context to reconcile.
3. **Owner, header absent** → the organization's `is_default` shop. This single line is what
   keeps every existing mobile install, every curl, and every un-migrated screen
   working unchanged.
4. **Owner, header is a UUID** → that shop, after asserting its `orgId` matches
   the caller's. Wrong org is `404`, not `403` — do not confirm another
   merchant's shop ids exist.
5. **Owner, header is `all`** → `shopScope: 'all'`, `shopId: null`,
   `visibleShopIds` = every unarchived shop in the org.

### 3.6 `all` is read-only, and that is enforced centrally

A write under `shopScope: 'all'` is ambiguous by construction — "add this product
to all my shops" is a different feature. Rather than trusting 22 services to
check, add a `@RequiresSingleShop()`-style assertion in the guard keyed off the
HTTP method: **any non-GET request with `shopScope: 'all'` is rejected** with a
`400` telling the client to pick a shop. Then services can assume `ctx.shopId` is
non-null on every write path, which is also what makes the TypeScript narrowing
pleasant instead of a `!` at 200 call sites.

Provide one helper so the intent reads the same everywhere:

```ts
// common/shop-scope.ts
export function requireShop(ctx: ActorContext): string {
  if (!ctx.shopId) throw new BadRequestException('Select a shop for this action');
  return ctx.shopId;
}

/** For reads: a where-clause value that is either one shop or all visible ones. */
export function shopWhere(ctx: ActorContext): string | FindOperator<string> {
  return ctx.shopId ?? In([...ctx.visibleShopIds]);
}
```

`shopWhere` deliberately mirrors `actorCondToWhereValue` in
`common/actor-filter.ts`, and there should be a `applyShopCondToQb` beside
`applyActorCondToQb` for the QueryBuilder paths. Reviewers already know that
shape.

### 3.7 Money caps are per-shop, and this is the sharpest correctness edge

`dashboard.service.getCashPosition` computes `availableBusinessCash`, and both
withdrawals and expenses are capped by it. If that stays owner-wide while stock
and sales go per-shop, a merchant can withdraw branch B's takings against branch
A's cap and the books will not tell them.

So: **cash position is computed per shop.** Under `shopScope: 'all'` it returns a
per-shop breakdown plus a rollup, and the rollup is display-only — the withdrawal
and expense endpoints are writes and therefore already require a single shop by
§3.6. The mini and full-employee expense allowances (`% of what they SOLD`)
likewise become per-shop, which falls out for free once the sales query filters.

### 3.8 The offline queue must capture the shop at enqueue time

`apps/mobile/store/offline.store.ts` queues mutations and `lib/sync.ts` replays
them on reconnect. If replay sends whatever shop is *selected at replay time*, a
sale recorded at branch A while offline can land on branch B's books after the
merchant walks across town and switches shops. That is silent, plausible, and
unrecoverable without manual correction.

Every queued mutation therefore stores its `shopId` alongside its payload, and
the replay path sets `X-Shop-Id` from the queued value, overriding the
interceptor. Existing queued items (written before this ships) have no `shopId`;
treat missing as "the user's default shop", which is exactly what they meant when
they had one shop.

### 3.9 React Query cache must not survive a shop switch

Roughly 40 keys in `lib/query-keys.ts` (both apps) are implicitly owner-scoped.
Threading `shopId` through every one of them is 40 edit sites and 40 chances to
miss one — and a missed one shows branch A's data under branch B's name, which
looks like a data-integrity bug rather than a caching bug.

**Take the blunt instrument: `queryClient.clear()` on shop switch.** The switch is
rare and deliberate, a full refetch is what the user expects, and it is
impossible to get partially right. Note it in `app-providers.tsx` so nobody
"optimises" it back into per-key scoping later.

### 3.10 The `Organization` is both the spine AND a scope

**Decision: build `organizations`, and put `org_id` on the data tables.** This
section records two reversals, because the reasoning is more useful than a clean
final answer would be.

#### Reversal 1 — build the org at all

An earlier draft argued to defer it, since an organization would be 1:1 with the
owner `User` until co-ownership exists. Billing alone would not have overturned
that: `subscriptions(owner_user_id, plan, shop_limit)` bills a merchant with four
branches as one customer perfectly well. Three other things did overturn it:

1. **This app already deletes accounts.** `DELETE /users/me` soft-deletes with a
   seven-day grace and then *anonymises*. If the owner `User` **is** the business,
   a founder closing their personal login destroys the billing identity and
   orphans the tenancy key on every table. A live hazard, not a hypothetical.
2. **Ownership must be transferable** — selling the business, or handing it to
   family, is normal. One column, not nineteen.
3. **"Cheap to add later" was true of schema and false of code.** `employer_id`
   runs through the whole roles system and `effectiveOwnerId` has 136 references.

#### Reversal 2 — `org_id` belongs on the data tables

The earlier draft then said `org_id` must live on `shops` and `employments` only,
never on the leaves, because a shop already implies its org. Normalisation-wise
that is true. It is still the wrong call, for four reasons:

1. **"All shops" becomes exact instead of array-dependent.** With `org_id` absent
   the rollup is `shop_id IN (:...visibleShopIds)` — an array assembled in the
   guard. If it is stale, or a branch was created mid-session, the rollup
   silently *under-reports* and looks like a plausible number. `org_id = :orgId`
   cannot drift: it is right by construction.
2. **Access control becomes directly expressible.** The rule you want — *an
   employee sees exactly the organization they are actively employed by* — is
   literally `WHERE org_id = :activeOrgId`. Expressing it through a shop-id array
   is the same rule at one remove, and one remove is where bugs live.
3. **Defence in depth on the tenancy boundary.** Two independent predicates guard
   it. A bug that leaks a `shop_id` across organizations is still caught by the
   `org_id` clause.
4. **It costs almost nothing.** Migration 032 is already altering all 19 tables
   and already backfilling through a join to `shops`. Adding a second column to
   the same `ALTER` and the same `UPDATE` is marginal — and since `owner_id` is
   dropped (§3.2), the net column count is unchanged.

The original worry — that depth in the hierarchy means depth in queries — was
misplaced. `owner_id` is *already* a denormalised tenancy key on all 17 of those
tables and it works fine. This is the same move, with the composite FK from §3.2
making it safer than what exists today.

**What is genuinely still true:** no query should ever *join through* the
hierarchy to establish tenancy. Filter on the columns on the row —
`org_id`, `shop_id` — never `JOIN shops JOIN organizations`. Queries stay one
level deep. That was the real content of the old rule, and it survives.

#### The two query shapes, for the whole codebase

| Intent | Filter |
|---|---|
| One branch | `org_id = :orgId AND shop_id = :shopId` |
| All branches ("All shops") | `org_id = :orgId` |

That is it. `visibleShopIds` is no longer a query input — it becomes purely a UI
concern (populating the switcher).

#### The entity

```ts
// apps/api/src/entities/organization.entity.ts
@Entity('organizations')
export class Organization {
  id: string;
  ownerUserId: string;         // users.id — the account that administers it
  pendingOwnerUserId: string | null;  // §3.12
  name: string;                // "Amina Trading". Shown on receipts across branches.
  taxId: string | null;
  logoUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
  // Billing lands here later — plan, status, shopLimit, currentPeriodEnd,
  // billingEmail. Deliberately NOT built now: additive columns on a table that
  // exists is exactly the property we are buying.
}
```

`ownerUserId` is a single column, not a membership table. Co-ownership becomes an
additive `organization_members(org_id, user_id, role)` later. Do not build it now.

#### What billing will look like when it arrives

Nothing to build; here so the shape is agreed. Subscription attaches to the
**organization**, plan tiered by shop count. `POST /shops` refuses with `402`
when `shopCount >= plan.shopLimit` — one enforcement point, because creating a
branch is the only thing that moves a merchant between tiers. A lapsed
subscription **downgrades to read-only, never deletes.** These are someone's books.

#### The merchant never sees any of this

A single-shop merchant must not learn the word "organization". Registration
silently creates an org named after them and one "Main Shop"; the org surfaces
only in settings (business name, tax id, logo for receipts) and when a second
branch appears. Label it **"Business" / "Entreprise"** in both apps' `i18n.ts` —
"Organization" is accurate in code and wrong in a UI for small traders.

### 3.11 Employment, branches, and moving between them

Four rules, in the order they matter.

#### 3.11.1 One open employment, one organization, one shop — already true

`employments.org_id` and `employments.shop_id` are both singular and `NOT NULL`.
Nothing new is needed to enforce "one organization at a time": hire refuses with *"Employee already has an
open employment"* and accept refuses with *"You already have an active
employment"*. `findActiveAsEmployee` returns one row and the guard builds one
`ActorContext` from it. The multi-shop feature must **not** relax any of this.

#### 3.11.2 Changing employer stays exactly as it is

Different employer means the existing lifecycle: `TERMINATION_REQUESTED` →
`TERMINATED`, then a fresh `PENDING` invite from the new employer, which now
names a shop. This is the "openly deactivate A before accepting B" flow and it
already works — it only gains a `shopId` on the invite.

#### 3.11.3 Changing branch under the *same* employer is a transfer, not a re-hire

Forcing terminate-and-rehire to move someone from branch A to branch B would
throw away tenure, `monthlyPay`, `commissionPct`, `expenseAllowancePct`, the
assigned role and the payroll history — and would leave the employee locked out
in between. That is a lot of damage for what the merchant experiences as "Amina
moved to the new branch on Monday".

Add a transfer that keeps the row:

- `PATCH /employments/:id/transfer` — employer proposes `{ shopId }`; writes
  `pending_shop_id`. Employment stays `ACTIVE`.
- `PATCH /employments/:id/accept-transfer` / `reject-transfer` — the employee
  decides, which is the consent you asked for. On accept: `shop_id =
  pending_shop_id`, `pending_shop_id = null`.

The employee keeps working at branch A until they accept, so there is no window
where they can do nothing. Add `pending_shop_id uuid NULL` to `employments` in
migration 032 while the table is already being altered.

**Hard precondition — refuse the transfer with `409` when the employee has
unsettled business at the current branch:**

- a `MINI_EMPLOYEE` with an open handover cycle (any `CONSIGNED_IN` lot with
  `quantity_remaining > 0`, or a `PENDING` `mini_settlement`), and
- any employee holding uncollected cash the branch has not reconciled.

Otherwise stock and cash straddle two branches and neither one reconciles. This
is the same instinct as the existing rule that a mini may only reject a sale
inside their open cycle — settle first, then move.

#### 3.11.4 Leaving an organization ends access to it, completely

> **Revised.** An earlier draft let a departed employee keep reading their own
> rows at a past branch. That is overruled by the rule below, which is simpler
> and stricter.

**An employee can see exactly one organization's data: the one they are actively
employed by.** When an employment is fully cancelled — `TERMINATED`, or rejected
— access to that organization ends completely and immediately. Not their own
sales, not their handovers, not the branch they worked at. Nothing.

This is one predicate, and it is the one from §3.10:

```sql
WHERE org_id = :activeOrgId
```

There is no historical-access branch in any query, no `historicalShopIds` on
`ActorContext`, and no own-rows-only special case to thread through 22 modules.
The earlier design added all three; deleting them is a straight simplification.
`ActorContext` for an employee is: their org, their shop, their role's services.

| | Active organization | Organization they left |
|---|---|---|
| Write | per their role | **no** |
| Read the books | per their role | **no** |
| Read their own past rows | yes | **no** |

**The records do not disappear — the access does.** Every sale they recorded
keeps its `actor_id`, every handover keeps its lines, the employment row keeps
its dates and pay. The employer's history is complete and correctly attributed.
The departed employee simply cannot open it. That separation — *attribution is
permanent, access is current* — is the single idea behind both this section and
§3.12.

**Cross-shop viewing, within the active org, is the future capability.** You
described it as "in the future" and it should stay there: v1 gives an employee
their assigned shop. When it arrives it is a new catalogue service key
(`shops.cross_view`) that a role may grant, widening their filter from
`org_id = :orgId AND shop_id = :shopId` to `org_id = :orgId`. No schema change —
which is exactly what putting `org_id` on the rows bought.

#### 3.11.5 One thing to decide, because the rule has a sharp edge

Pay records. Under the rule above, an employee who leaves loses access to their
own salary history — the `/my-salary` page goes empty for a job they held for
three years. `salary_payments` rows survive, so nothing is lost; they just cannot
see them.

That is defensible (their payslips are the employer's records too) but it is
worth deciding deliberately rather than discovering. Three options:

1. **Strict, as written** — nothing survives termination. Simplest, and it is
   what you asked for.
2. **Salary only** — `/my-salary` reads `salary_payments WHERE employee_id = me`
   with no org filter. One endpoint, one exception, no other module affected.
   This is the narrow carve-out if you want one.
3. Export-on-exit — the app offers a PDF of their pay history at termination and
   access still ends. More work, cleanest story.

**This gates Phase 3, not Phase 4.** It decides the deletion and termination
checks in `users.service` / `employments`, both of which land in Phase 3 — so
settle it before that branch opens, not when the scoped queries are written.

Recommendation: **option 2.** It is a single query in a module that is already
outside the service-gating system (`/my-salary` is part of the "always-on core" —
`CLAUDE.md` says an employee must always "see what they are owed"), so the
exception costs one line and contradicts nothing else. But it is your call, and
option 1 is a perfectly coherent product.

### 3.12 Transferring ownership of an organization

The organization exists largely so this is possible (§3.10). Build it.

`organizations` gains `pending_owner_user_id uuid NULL`, and the flow mirrors the
employment invite — **propose, then accept**:

- `POST /organizations/me/transfer` — `{ newOwnerUserId }`. Owner only.
- `PATCH /organizations/me/transfer/accept` | `/reject` — the nominee decides.
- `DELETE /organizations/me/transfer` — proposer cancels while pending.

Consent is not ceremony here: an organization carries supplier debts, payroll
obligations and a subscription. Pushing that onto someone without their
agreement would be handing over liabilities, not a gift.

**Preconditions on the nominee**, checked at propose *and* re-checked at accept
(the window between them is days, and anything can change in it):

- a real account — not `isMiniEmployee`, not `isExternalEmployee`, not
  `deletedAt`/`anonymizedAt`;
- ~~does not already own an organization~~ — **struck, see §3.14.** Every user is
  seeded one, so this would make transfers impossible. A user may own several
  organizations; "one at a time" binds employment, not ownership.

**On accept, in one transaction:**

1. `organizations.owner_user_id = newOwnerUserId`, clear `pending_owner_user_id`.
2. **If the nominee had an active employment with this same organization,
   terminate it.** This is the common case — promoting your manager — and
   without it they end up owner *and* employee of the same business, which makes
   `JwtAuthGuard` resolve them to `FULL_EMPLOYEE` and quietly restrict the new
   owner on their own books.
3. Write an activity-log entry. An ownership change is the single most
   consequential act in the system and must be visible afterwards.

> **Superseded (2026-09-14).** The "one column" argument below assumed §3.2
> dropped `owner_id` everywhere. It was kept on five tables as the rows' holder,
> and several person-keys (`employments.employer_id`, the business as supplier or
> debtor, payment payee/payer) mean "the owner of this business". A transfer
> that only changed `owner_user_id` left the new owner reading empty stock and
> sales, full employees still acting for the previous owner, and a mini's
> handover unable to find their debt. `OrganizationsService.rehomeBusiness` now
> moves all of them inside the hand-over transaction, after
> `pinPreviousOwnerAsActor` keeps who-did-what attributed. Tested live with a
> business handed over mid-trade (full employee selling, mini holding stock,
> payroll on the books).

#### Why the transfer is now genuinely one column

Because §3.2 **drops** `owner_id` rather than keeping it, no data row records who
owns the business. Tenancy is `(org_id, shop_id)`, and neither changes. So a
transfer writes exactly one column on one row, and there is no stale copy left
anywhere to go wrong. This is the payoff for the schema decision, and it is why
that decision and this endpoint have to be taken together.

`shop-isolation.spec.ts` still asserts it: after `owner_user_id` changes, every
module reads and writes correctly under the new owner.

#### The former owner: attribution stays, access ends

The same separation as §3.11.4. The previous owner's `actor_id` is on every row
they created and stays there, so the new owner can see exactly what was done
before they took over. Their *access* ends the instant `owner_user_id` changes,
because access is derived from `organizations.owner_user_id` and active
employment — never from anything written on a data row.

Add a small append-only record so the succession itself is legible:

```ts
@Entity('organization_ownership_history')
export class OrganizationOwnershipHistory {
  id: string;
  orgId: string;
  fromUserId: string | null;   // null for the founding row
  toUserId: string;
  transferredAt: Date;
  note: string | null;
}
```

Written in the transfer transaction and at registration. It is the one fact that
cannot be reconstructed afterwards — `actor_id` tells you who did a thing, never
who was responsible for the business when they did it. One narrow table, and
"owned by X from Jan 2024 to Mar 2026" is the sort of thing a buyer, an auditor
or a dispute asks for.

### 3.13 Account deletion — owner vs employee

#### 3.13.1 The mechanism is already right, and it already exists

`purgeExpiredAccounts` in `users/users.service.ts` **anonymises rather than
deletes**: it keeps the `users` row, blanks email/phone/DOB/role, renames to
`deleted_user_<shortid>`, sets `name` to the tombstone, and replaces the password
hash with random bytes. Its own comment says why — *"Keeps the row so
transactional history (debts, sales, consignments) stays intact for
counterparties."*

That is the answer to the concern about employee data. **No row is ever removed,
so nothing can dangle.** `actor_id` on sales, inventory entries, payments and
stock movements keeps pointing at a live row; the employment survives; salary
history survives; inventory is untouched. Deleting an employee account means
*"this person becomes unreachable and their personal details go"*, never *"their
work disappears"*. It is the same instinct as business rule 9: a rejected sale is
stamped and kept, never deleted.

`requestDeletion` also already refuses for `isMiniEmployee || isExternalEmployee`
— *"Employee profiles are deleted by the employer"*. So the only case genuinely
open today is a **full employee with their own account**.

#### 3.13.2 The symmetric rule

> **Nobody may delete an account while they still hold someone else's
> responsibility.** An owner transfers the business first; an employee settles up
> and leaves the job first.

| Who | Must first | Enforcement |
|---|---|---|
| Owner running an organization | Transfer ownership (§3.12) | `409` while `organizations.owner_user_id = me` and the org holds any shop with data |
| Full employee | Leave the job, and settle | `409` while an open employment exists, or stock/handover is unsettled |
| Mini / external employee | — | Already refused; the employer removes them |

For the owner this is exactly what you asked for: **you cannot walk away from a
business, you can only hand it over.** An owner whose organization is genuinely
empty (registered, never traded) should still be allowed to leave without
inventing a recipient — so gate on *the org holding data*, not on the org
existing.

#### 3.13.3 Employee preconditions, and one that should NOT block

Refuse deletion with `409` and a readable sentence while any of these hold:

1. **An open employment** — `PENDING`, `ACTIVE` or `TERMINATION_REQUESTED`. This
   is the main gate and it subsumes most of the rest.
2. **Unsettled consigned stock** — any `CONSIGNED_IN` lot on their books with
   `quantity_remaining > 0`. A mini holds the employer's goods on their *own*
   books, so an abandoned account strands real inventory: the employer's
   `CONSIGNED_OUT` row says the goods are out there with nobody to return them.
3. **A `PENDING` mini settlement** — cash and stock mid-handover.

**Unpaid salary must *not* block.** That is money the *employer* owes; blocking
on it punishes the employee for the employer's inaction and gives a bad employer
a way to hold someone's account hostage. Warn on the confirmation screen, let
them proceed — the `salary_payments` rows survive anonymisation intact, so the
debt remains provable either way.

#### 3.13.4 Deliberately do NOT move the gate into termination

The tempting alternative is to require settlement before *termination*, so
deletion only has to check "no employment". Don't: an employee who absconds could
then never be terminated, and the employer would be stuck with an `ACTIVE`
employment forever. Termination must stay unilaterally possible. Someone who
walks away simply never deletes their account, and nothing breaks — which is the
correct failure mode.

#### 3.13.5 Two small additions worth making

- **A tombstoned employee must still read as a person to their employer.** The
  employment row survives, so `/employees` should render *"Former employee
  (account deleted)"* rather than `deleted_user_a1b2c3d4`. Purely presentational,
  and the alternative looks like a bug.
- **Snapshot the employee's display name onto `mini_settlements` at approval
  time.** Otherwise a handover report reprinted next year silently changes from
  "Amina" to the tombstone. One `varchar`, and the codebase already snapshots
  this way (`mini_settlements.rejected_lines`, `usd_to_fc_rate_snapshot`).
  Optional, but cheap and hard to retrofit once reports exist.

#### 3.13.6 The gap this leaves

A mini or external employee cannot get their own PII removed — only the employer
can, and there is no endpoint for a mini equivalent to
`DELETE /employments/:id/external`. Add `DELETE /employments/:id/mini` with the
same settlement preconditions, anonymising the mini's user row. Worth doing in
this feature since the deletion rules are being touched anyway, and a real person's
phone number sits in that row.

---

### 3.14 What happens to data that pre-dates organizations and shops

Every account today has books but no organization and no shop. The short answer:
**nothing moves.** No row is rewritten, relocated or deleted. Two columns are
filled in on rows that already exist, and one column is dropped.

```
for every user            → create 1 organization + 1 shop ("Main Shop", is_default)
for every existing row    → org_id, shop_id = that user's organization and default shop
then                      → DROP COLUMN owner_id
```

A merchant who has never heard of branches signs in afterwards and sees exactly
what they saw before: the same stock, the same debts, the same history. The shop
switcher stays hidden at one shop (Phase 5), so there is no new UI either. They
only ever learn the feature exists when they add a second branch.

The seed covers **every** user — including ones with no rows, anonymised ones, and
external employees. A total seed is what lets step 4 of the migration set
`NOT NULL` with no fallback branch, and one extra row per account is free.

#### The one population where the naive backfill is wrong: mini employees

A mini holds the employer's goods **on their own books** — `CONSIGNED_IN` lots
with `owner_id = the mini`. Backfilled naively, those land in the *mini's own*
organization, and that breaks §3.11.4 in both directions at once:

- the mini acting for their employer filters on `org_id = employer's org` and
  sees **none of their own stock** — surfacing as an empty inventory and a
  "nothing to hand over" handover screen;
- a mini who **leaves** keeps seeing those sales forever, which is exactly what
  the rule forbids.

So those rows must resolve to the **employer's** organization and the
employment's shop. It is traceable without guesswork: a `CONSIGNED_IN` entry
carries `supplier_user_id = the consigning employer`
(`consignments.service.ts:343`), so the backfill keys on that column rather than
on `owner_id`.

**Split by row, not by user.** A real user hired as a mini may also run their own
business. Their `PERSONAL` and `SUPPLIER` stock stays in their own organization;
only `CONSIGNED_IN` and what derives from it moves to the employer.

> **Corrected while building Phase 1.** Two things in the paragraph above were
> wrong against the entities:
>
> 1. **`mini_expenses`, `mini_settlements` and `mini_team_members` need no
>    correction at all.** Their `owner_id` is *already* the employer — the entity
>    says so in as many words: *"Employer whose books the expense books against
>    on approval"*, *"Employer/supplier who receives the cash and returned
>    goods"*. The naive backfill puts them in the right organization. Only three
>    tables move: `inventory_entries` (the `CONSIGNED_IN` lot), and the
>    `sale_transactions` and `stock_movements` that hang off it by
>    `inventory_entry_id`.
> 2. **Keying on `supplier_user_id` alone is actively dangerous.** `CONSIGNED_IN`
>    is not only the mini path — it is also an *ordinary* consignment between two
>    independent merchants (business rule 7). Those lots are the debtor's own
>    books: their stock, their sales, their debt. Moving them into the supplier's
>    organization would hand one merchant another merchant's inventory. In the
>    dev database that was all 51 consigned lots.
>
> The rule is therefore narrowed to lots whose owner is a **mini employee of
> that same supplier**:
>
> ```sql
> JOIN users u       ON u.id = ie.owner_id AND u.is_mini_employee
> JOIN employments e ON e.employee_id = ie.owner_id
>                   AND e.employer_id = ie.supplier_user_id
> ```
>
> Both branches are verified in migration 032 against real and synthetic
> fixtures: the mini's lot moves to the employer's org and default shop with
> `owner_id` untouched; all 51 independent lots stay where they are. Keying on `supplier_user_id` also handles a mini who
worked for two employers over time, which keying on their *current* employment
would silently get wrong.

> **Decide this before writing migration 032.** It was flagged as open earlier
> and the backfill forces the issue, because the migration bakes the answer in.
> The alternative — leave minis on their own books and accept that a departed
> mini keeps seeing their consigned sales — is coherent and much less work, but
> it contradicts §3.11.4. Recommendation: move them, since the access rule is the
> thing you actually asked for.

#### Tables with no `owner_id` to backfill from

- **`payments`** — reached through `supplier_debt_id` / `debtor_credit_id`, which
  do carry it. Every creation path in the codebase sets one of the two (verified
  in `payments.service.ts` and `mini-settlements.service.ts:1402`), but assert it
  rather than trust it: count rows where both are NULL **before** the `NOT NULL`
  step, and fail the migration loudly if any exist.
- **`consignment_requests`** — the supplier pair backfills from `supplier_id`.
  The debtor pair is filled **only where `status = 'ACCEPTED'`**; a `PENDING`,
  `REJECTED` or `CANCELLED` request never had a receiving branch, and inventing
  one would be fabricating history. Those stay NULL, which is what the nullable
  columns mean.
- **`employments` / `salary_payments`** — backfill from `employer_id`.

#### A contradiction this question exposed in §3.12

§3.12 required that an ownership-transfer nominee **"does not already own an
organization."** But the seed gives *every* user one — so no nominee would ever
qualify and the transfer could never succeed.

**Correction: a user may own more than one organization. Drop that
precondition.** The "one at a time" rule you specified is about *employment*, not
ownership — an employee works for one business at a time. Someone who inherits or
buys a second business genuinely owns two, and pretending otherwise was an
invented constraint.

Two consequences, both worth stating:

- An owner with 2+ organizations needs an **organization switcher above the shop
  switcher**. Hidden at one org, exactly like the shop switcher is hidden at one
  shop.
- **"All shops" means all shops in the selected organization**, never across
  organizations. Two businesses must never pool their books — that would be the
  original problem this whole feature exists to fix, one level up.

#### Verification queries, to run after the migration and keep

1. No `org_id IS NULL` or `shop_id IS NULL` in any scoped table.
2. Exactly one organization per user; exactly one default shop per organization.
3. No `owner_id` column survives on the 17.
4. Zero rows where `org_id` disagrees with the shop's `org_id` — the composite FK
   should make this impossible, so this is belt-and-braces on the migration.
5. `SELECT count(*) FROM payments WHERE supplier_debt_id IS NULL AND debtor_credit_id IS NULL` = 0.
6. Per user, total row counts by table match a snapshot taken **before** the
   migration. Nothing was created, nothing was lost.
7. If minis are moved: every `CONSIGNED_IN` lot's `org_id` equals its
   `supplier_user_id`'s organization, not its `owner_id`'s.

Take the pre-migration snapshot for (6) as a throwaway table in the same
migration and diff it in `down()`-adjacent tests. Row counts are the cheapest
proof that a backfill did not eat anything.

---

---

## 4. Phases

Each phase should land as its own branch and be independently shippable. Phases
1–3 change no behaviour for anyone: after phase 3 every user has exactly one shop
and the app is byte-identical to today. That is the property that makes this safe.

### Phase 1 — Schema and seed (`feat/step-1-orgs-and-shops-schema`) — **DONE 2026-09-11**

> **Built as additive-only, and the plan below is amended accordingly.** Steps 5
> (`SET NOT NULL`), 6 (swap the unique constraints) and 8 (`DROP COLUMN
> owner_id`) were moved out of migration 032 into a new **migration 033 at the
> end of Phase 4**. They cannot run here:
>
> - `SET NOT NULL` rejects every write from the 23 services that still set only
>   `owner_id` — the app stops working the moment 032 runs and stays broken until
>   the last Phase 4 module lands.
> - Adding a *nullable* `shop_id` to `UQ_product_prices_owner_product` **weakens**
>   it instead of extending it: PostgreSQL treats NULLs as distinct in a unique
>   index, so rows written by unmigrated code would stop colliding entirely and
>   the duplicate product-price rows the constraint exists to prevent would
>   silently appear.
> - `DROP COLUMN owner_id` belongs after the code that reads it is gone.
>
> Keeping them out is what actually delivers the property this plan is built on —
> *phases 1–3 change nothing for anyone*. Verified: an insert carrying only
> `owner_id` is still accepted (the composite FK is MATCH SIMPLE, so it skips
> when either column is NULL), while a mismatched `(org_id, shop_id)` pair is
> refused by the database. The API boots and serves against the migrated schema.
>
> **What shipped:** `Organization`, `Shop` and `OrganizationOwnershipHistory`
> entities (registered in `app.module.ts` *and* `database.config.ts`), nullable
> `org_id`/`shop_id` on all 19 scoped entities, `org_id` on `employee_roles`,
> `pending_shop_id` on `employments`, the four consignment tenancy columns, and
> `1000000000032-AddShops.ts` — seed, backfill, the mini correction, composite
> FKs, hot-path indexes, and an in-transaction assertion that fails the migration
> loudly if any table is left half-scoped.
>
> **One schema wart found:** `external_transactions.owner_id` is
> `character varying` while the other 33 tenancy/person columns are `uuid` (its
> entity omits the type, so TypeORM defaulted it). The backfill casts rather than
> altering the column, because migration 033 drops `owner_id` anyway.
>
> Dev-database result: 10 users → 10 organizations, 10 default shops, 10
> ownership-history rows; 0 null-tenancy rows; 0 org/shop disagreements; every
> row count unchanged.

- `apps/api/src/entities/organization.entity.ts` and `shop.entity.ts`, both
  exported from `entities/index.ts`.
- Register **both** in `app.module.ts` **and** `database/database.config.ts`
  (they maintain separate entity lists — forgetting the second is the classic
  miss and shows up only when a migration is generated).
- Migration `1000000000032-AddShops.ts`, idempotent throughout
  (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`,
  `CREATE INDEX IF NOT EXISTS`):
  1. Create `organizations`, then `shops` + partial unique index on
     `(org_id) WHERE is_default`.
  2. **Seed one organization and one shop per user**:
     `INSERT INTO organizations (owner_user_id, name) SELECT id, COALESCE(name, username) FROM users`,
     then one `'Main Shop'` per organization — every user, not only ones with
     data. A user with no rows today may have rows tomorrow, and a total seed is
     what lets step 4 set `NOT NULL` without a single fallback branch. Two rows
     per account is free.
  3. `ADD COLUMN org_id uuid NULL, shop_id uuid NULL` on all 19 tables;
     `org_id` only on `employee_roles`; the four consignment tenancy columns
     (`supplier_org_id`/`supplier_shop_id` not null, `debtor_*` nullable);
     `employments.pending_shop_id`; `organizations.pending_owner_user_id`.
     Create `organization_ownership_history` (§3.12).
  4. Backfill both columns in one pass, keyed on the column being replaced —
     `owner_id` for the 17, `employer_id` for `employments`/`salary_payments`,
     `supplier_id` for the `consignment_requests` supplier pair (the debtor pair
     stays NULL for unconfirmed requests and is backfilled from `debtor_id` only
     where `status = 'ACCEPTED'`):
     ```sql
     UPDATE inventory_entries t SET org_id = o.id, shop_id = s.id
       FROM organizations o JOIN shops s ON s.org_id = o.id AND s.is_default
      WHERE o.owner_user_id = t.owner_id;
     ```
     Seed one `organization_ownership_history` row per org (`from_user_id NULL`).
  5. Add FKs and indexes on `(shop_id)` and composite `(shop_id, created_at)`
     where `1000000000021-AddHotPathIndexes.ts` already indexes
     `(owner_id, created_at)`. **No `SET NOT NULL` here** — see the note above.
  6. Add `UQ_shops_id_org` and the composite FKs from §3.2 — 19 tables plus both
     consignment pairs. MATCH SIMPLE means a row with NULL tenancy skips the
     check, which is what keeps unmigrated services writing.
  7. Assert the backfill is total, inside the transaction, and throw if it is
     not: a row with no organization does not error later, it silently stops
     existing for its owner.

  **Done by migration 034** (`TightenShopTenancy`): `SET NOT NULL` on all 19
  tables, the unique-constraint swaps (names looked up in `pg_constraint`), and
  `DROP COLUMN owner_id` — **on 12 tables, not 17.** See the correction below.
- `down()` reverses in order; dropping `shops` last.

**Verify before moving on**: `pnpm build && pnpm migration:run`, then queries
asserting (a) no `org_id`/`shop_id` IS NULL in any scoped table, (b) exactly one
organization per user, (c) exactly one default shop per organization, (d) no
`owner_id` column survives on the 17, and (e) zero rows where a row's `org_id`
disagrees with its shop's — which the composite FK should already make
impossible, so this one is belt-and-braces on the migration itself.

### Phase 2 — Context plumbing (`feat/step-2-shop-context`) — **DONE 2026-09-11**

- `ActorContext` gains `orgId`, `shopId`, `visibleShopIds`, `shopScope` and
  `shopArchived`; `common/shop-scope.ts` carries `requireShop`,
  `shopWhereValue` and `applyShopScopeToQb` (mirroring `common/actor-filter.ts`).
- `shops/shop-context.service.ts` + a `@Global()` `ShopsModule` — global for the
  same reason `EmploymentsModule` is: the guard is applied with `@UseGuards` on
  21 controllers across as many modules. Phase 3 adds the controller beside it.
- `JwtAuthGuard` resolves the tenancy pair, and enforces **two** write rules
  centrally, keyed off the HTTP method: no write under `all` (§3.6), and no write
  to an archived branch (§3.1 — "readable forever, writable never", which
  otherwise had no enforcement point anywhere in the plan).
- 16 new guard specs: all five resolution cases, both employee refusals, the
  `self`-persona case, the pre-shops employment fallback, and the write rules.
  184 tests green.

> **One bullet pulled forward from Phase 3: registration creates the
> organization.** Phase 2 is not behaviour-neutral without it. Migration 032
> seeds every account that existed when it ran, but a user created *after* it —
> by `POST /auth/register`, or by an employer creating a mini or external
> employee — would have no organization, and the guard resolves an owner through
> exactly that row. Every authenticated request would 404, including the
> always-on core that lets an employee read their salary and resign.
>
> `ShopContextService.ensureForUser` is idempotent, takes an optional
> `EntityManager`, and is called from all three user-creation paths;
> `auth.service.register` now creates user + organization + default shop in one
> transaction. The **mini** and **external-employee** paths need it too, which
> the plan did not say: those users have no organization of their own until
> their employment ends, and then they become an owner with nothing.
>
> Verified end to end against the running API: no header → 200 on the default
> shop; `X-Shop-Id: all` → 200 on a read and `400 Select a shop for this action`
> on a write; another merchant's shop id → `404 Branch not found`; an ordinary
> write with no header → 201, exactly as before. EN/FR messages added to
> `common/i18n/messages.ts`.

### Phase 3 — Organization + shops CRUD, registration (`feat/step-3-orgs-shops-module`) — **DONE 2026-09-12**

> **Shipped:** `shops/` gains `ShopsService` + `ShopsController` and
> `OrganizationsService` + `OrganizationsController`; the `shops.manage` service
> key (OWNER-only, group PEOPLE) with EN/FR dashboard labels; `/auth/me` now
> carries `organization`, `organizations`, `shops` and `defaultShopId`;
> account-deletion gates; `DELETE /employments/:id/mini`; 19 new specs (205
> green). Registration already created the org+shop — pulled forward in Phase 2.
>
> **Four things the plan did not have, each forced by something that broke:**
>
> 1. **`PATCH /shops/:id/default`.** Without a way to move the default flag the
>    plan is a trap: a headerless request resolves to the default shop, an
>    archived shop refuses writes, so a merchant who outgrows their first branch
>    could never close it. Archiving the default is refused (409), as is
>    archiving a branch that still has employees assigned.
> 2. **`X-Org-Id`, and deterministic ordering without it.** Accepting a
>    transferred business leaves you owning two organizations — and `findOne` by
>    `ownerUserId` then picks one by row order. Live test: the new owner's
>    `/auth/me` showed the wrong business, and their ownership history showed the
>    wrong succession. Oldest-first by default; the header selects; a foreign org
>    id is `404`, same reasoning as a foreign shop id.
> 3. **The former owner is re-seeded a business.** Transferring the business you
>    registered with leaves you administering nothing, and an owner is resolved
>    through exactly that row — so the previous owner 404'd out of their entire
>    account, including the always-on core. They now get the same empty business
>    a new account starts with. Same totality rule as §3.14.
> 4. **The deletion gate has to check `owner_id` too, until migration 033.**
>    Services still write only `owner_id`, so an `org_id`-only check sees an
>    empty business: a brand-new account with stock on the shelf deleted
>    cleanly in the live test. Both columns are checked, and the second half of
>    each clause dies with `owner_id` in Phase 4.
>
> Verified live: `/auth/me` tenancy block; open a branch; duplicate name → 409;
> archive the default → 409; write to a closed branch → 409 while reads still
> 200; delete an account owning a trading business → 409, one that never traded
> → 200; propose → offer visible → accept → ownership, employment termination
> and succession row all move; the former owner keeps a working account.

- `apps/api/src/shops/` following the standard module layout
  (`shops.module.ts` / `.controller.ts` / `.service.ts` / `dto/`).
- Endpoints, all `@ApiTags('shops')` + `@ApiBearerAuth()`:
  - `GET /shops` — the caller's shops. **No `@RequiresService`**: an employee
    must be able to see which branch they are in, the way they can always see
    their own salary. Returns only their employment's shop for an employee.
  - `POST /shops` — create a branch. `@AllowedFor(['OWNER'])`.
  - `PATCH /shops/:id` — name, address, phone, receipt header/footer.
  - `PATCH /shops/:id/archive` and `/unarchive`.
  - `DELETE /shops/:id` — refuse with `409` if the shop holds any row at all, and
    refuse ever for the default shop. Archive is the real path; delete exists
    only for a branch created by mistake five minutes ago.
- `GET /organizations/me` and `PATCH /organizations/me` — business name, tax id,
  logo. `@AllowedFor(['OWNER'])`, gated on the new `shops.manage`. There is no
  `POST` and no `DELETE`: an organization is created with the account and dies
  with it, so the only lifecycle verb is edit.
- `auth.service.register()` creates **user + organization + default shop in one
  transaction**. `RegisterDto` gains optional `businessName` and `shopName`
  (defaulting to the username and `'Main Shop'`). A partial failure here would
  leave an account that cannot write anything, so the transaction is not optional.
- `/auth/me` returns `organization`, `shops: [...]` and `defaultShopId` so clients
  can render a switcher on first paint without a second round trip. Follows the
  existing `activeEmployment` precedent in `toPublic`.
- **Ownership transfer** (§3.12): `POST /organizations/me/transfer`,
  `PATCH .../accept` | `/reject`, `DELETE .../transfer`. Preconditions checked at
  both propose and accept; on accept, terminate the nominee's employment with
  this org in the same transaction.
- **Deletion gates** (§3.13). In `users.service.requestDeletion`, beside the
  existing mini/external refusal:
  - refuse while `organizations.owner_user_id = me` **and** the org holds data —
    "transfer your business first";
  - refuse while an open employment exists, or `CONSIGNED_IN` stock with
    `quantity_remaining > 0`, or a `PENDING` mini settlement;
  - **do not** refuse on unpaid salary — warn only (§3.13.3).
  Every refusal returns a sentence the app can show verbatim, with EN/FR in
  `common/i18n/messages.ts`.
- `DELETE /employments/:id/mini` (§3.13.6), mirroring the external-employee path.
- New service key `shops.manage` in `ServiceKey` + `DEFINITIONS`, group `PEOPLE`,
  `tiers: ['OWNER']`. Creating and renaming branches is ownership, the same
  argument that keeps `withdrawals` and `currency.rates` owner-only. Add EN/FR
  labels under `roles.svc` in `apps/dashboard/lib/i18n.ts`.
- `route-annotations.spec.ts` will fail until the new controller is annotated —
  that is the test doing its job.

### Phase 4 — API scoping, the bulk (`feat/step-4-shop-scoped-queries`) — **DONE 2026-09-12**

> ### ⚠ Two gaps closed afterwards, both found by testing rather than reading
>
> **Hiring was broken.** Migration 034 made `employments.org_id`/`shop_id` NOT
> NULL and **no hire path set them** — all three (`create`,
> `createMiniEmployee`, `createExternalEmployee`) inserted without a branch, so
> every hire was a 500. Unit tests with mocked repositories passed happily; only
> a real request against a real database showed it. Two more of the same:
> `mini_settlements` booking a mini's expense onto the employer's books, and
> `salary_payments` creating a payroll row.
>
> **`shops/tenancy-writes.spec.ts`** is the cheap version of that discovery: it
> scans every `create(Entity, {…})` for the 19 NOT NULL tables and fails if the
> literal carries no branch. Add a table to its list when a new one gains the
> pair.
>
> **The §3.11.3 transfer endpoints did not exist.** Phase 4 item 10 listed them
> and the scoping pass skipped them. Now built: `PATCH /employments/:id/transfer`
> (employer proposes, refused with 409 while the employee holds consigned stock
> or has a PENDING handover), plus `/transfer/accept` and `/transfer/reject`,
> which carry **no `@RequiresService`** — answering a proposal about your own job
> is the employment relationship, not a feature an employer lends out. Verified
> live: proposed, employee still at the old branch, employer cannot answer for
> them (403), employee accepts, context follows them to the new branch.

> **All 16 modules converted**, plus `activity-logs`, `employee-roles` (org-scoped,
> no shop — a role is reusable at every branch) and the last person-keyed
> lookups in `employments` / `salary-payments`. Migration **034** then tightened
> the schema. 225 tests green, including every business rule they carry: stock priority (rule 2) now
> applies *within a branch*, the rename cascade (rule 4) filters `org_id` +
> `shop_id` across all four tables, and the price guard (rule 1) reads the cost
> of a lot that is already branch-local. Plus the two helpers every
> other module will use (`readScope` / `writeScope` in `common/shop-scope.ts`),
> a shared `testCtx` fixture, and **`shops/shop-isolation.spec.ts`**, which fails
> if an owner-scoped filter survives in any module listed as converted. Add each
> module to `CONVERTED_MODULES` as you finish it. 214 tests green.
>
> **Conversion pattern** (keeps every intermediate state shippable):
> reads use `where: { ...readScope(ctx), … }`, writes spread `...writeScope(ctx)`
> **and keep `ownerId`** until migration 033 drops the column at the end of the
> phase. QueryBuilder paths filter `org_id` then `shop_id` when `ctx.shopId` is set.
>
> ### ⚠ §3.2 was wrong to drop `owner_id` everywhere
>
> The plan called `owner_id` "a column doing two jobs" and then dropped it
> outright — which silently discards the second job on the tables where it
> matters. A mini-employee's `CONSIGNED_IN` lot carries the **employer's**
> `org_id`/`shop_id` (§3.14) while `owner_id` says **which mini** is holding it.
> Same for the sales they make off that lot and the debt they owe for it. Drop
> the column and two minis working one branch become indistinguishable, and
> `mini-settlements` — which asks "whose books" in six separate queries — has
> nothing left to ask with.
>
> Migration 034 therefore splits the 17:
>
> - **dropped (12)** — `product_groups`, `product_variants`, `product_prices`,
>   `quantity_discounts`, `expenses`, `withdrawals`, `external_contacts`,
>   `external_transactions`, `mini_expenses`, `mini_settlements`,
>   `mini_team_members`, `employee_roles`. Here `owner_id` meant only "whose
>   books", and the pair replaces it exactly.
> - **kept as a holder key (5)** — `inventory_entries`, `sale_transactions`,
>   `stock_movements`, `supplier_debts`, `debtor_credits`. Each carries a
>   `COMMENT ON COLUMN` saying so.
>
> A rename to `holder_user_id` would say this better and is worth doing
> deliberately; it was not worth bundling into the migration that also adds
> every NOT NULL.
>
> The unique constraints follow the same logic: `product_prices` and
> `product_groups` become `(shop_id, …)`, while `supplier_debts` and
> `debtor_credits` become `(shop_id, owner_id, counterparty)` — a mini and their
> employer can both owe the same supplier from the same branch.

> **A consignment now names four branches, and they all hold.** Live, across two
> businesses that each have two branches: the supplier consigns 10 rice *from*
> their Branch B (50 → 40, their default untouched), the debtor confirms *into*
> their Branch B (10 arrives there, their default untouched), and the two halves
> of the balance name each other — credit `shop=Supplier B, counterparty=Debtor B`
> and debt `shop=Debtor B, counterparty=Supplier B`, both $15. A $5 payment then
> moved both to $10 with no other row touched. That pairing is what option 1
> bought.
>
> **A payment belongs to two businesses, so its own `shop_id` cannot answer for
> both.** Found live: the supplier's branch reported **zero** cash after being
> paid, because the payment row records the *paying* branch. The receiving
> branch is the one holding the `DebtorCredit` the payment settles — a row on
> the receiver's own books — so `getCashPosition` and `sumPeriodIncome` now join
> through `debtor_credit_id` instead of filtering the payment's own tenancy.
> Verified: cash received at Supplier Branch B shows there and nowhere else.
>
> **§3.7 is enforced — the sharpest correctness edge in this plan.**
> `getCashPosition` is per branch, so the withdrawal and expense caps are too.
> Live: branch A earns \$50 and branch B earns nothing → A reads
> `businessCash 50 / profitCash 40`, B reads `0 / 0`, the rollup reads 50. A
> \$20 expense and a \$30 withdrawal at B are both refused against B's own zero;
> the same expense and a \$10 withdrawal at A succeed. Before this, B could have
> spent A's takings and the books would never have said so.
>
> **Verified against the running API, which is the point of the whole feature:**
> 10 rice at the default branch and 3 at Branch B report as 10 / 3 / 13 (rollup)
> — not pooled. A sale at Branch B deducts B's stock only (3 → 1), appears in B's
> history and the rollup but not the default branch's, and the price guard still
> fires correctly on B's own cost.
>
> Four findings worth keeping:
>
> - **A stock movement's tenancy is derived from its lot, never passed in.**
>   `StockMovementsService.record` reads `entry.orgId` / `entry.shopId`, so a
>   movement can never disagree with the stock it moved, and callers cannot get
>   it wrong.
> - **`counterparty_*` earns its keep immediately.** `getDebtorDetail` looks up
>   the debtor's side of a balance; with two branches trading with one debtor,
>   the user pair alone cannot say which row is theirs. The counterparty filter
>   from migration 033 makes it exact, and the query reads as the question it is
>   asking.
> - **The isolation spec needs explicit exemptions.** Some columns name a
>   *person*, not a set of books — a mini's own consigned lots, a handover
>   addressed to them. Those are the sites most likely to be "helpfully"
>   converted by someone sweeping the code. `shop-isolation.spec.ts` honours a
>   `tenancy-exempt:` comment on the line above, so each one is deliberate and
>   reviewable rather than invisible.
> - **The quantity-discounts mini special case dissolved.** It used to resolve a
>   mini to `employment.employerId` by hand, because their `effectiveOwnerId` is
>   themselves. Their `orgId` is already the employer's business, so the ordinary
>   filter now reads the right config for every tier — evidence that the §3.5
>   rule-2 correction was right.

> ### Debt ↔ credit pairing — **settled: option 1** (2026-09-12)
>
> `supplier_debts` and `debtor_credits` now carry `counterparty_org_id` /
> `counterparty_shop_id`: `org_id`/`shop_id` say which of *my* branches a balance
> belongs to, these say which of *theirs*. Without them the two halves of one
> balance are paired only by user pair, and per-branch debts make that ambiguous
> the moment a supplier has two branches trading with the same debtor —
> `payments.approvePayment` runs on the supplier's side, settles a row living on
> the debtor's books, and would have to guess which credit to clear.
>
> Migration **`1000000000033-AddCounterpartyBranch.ts`** adds and backfills them
> (every account had one branch, so the counterparty's default shop *is* the
> branch they traded from — 5/5 debts and 5/5 credits filled, 0 mismatched
> pairs). The end-of-phase tightening moves to migration **034**.
>
> Set these on every debt/credit creation path as `payments`, `consignments`,
> `inventory.receive` and `mini-settlements` are converted.

Work module by module; each is independently reviewable. Suggested order, easiest
first so the pattern is established before the hard ones:

1. `pricing`, `product-groups`, `quantity-discounts` — simple CRUD, few queries.
2. `inventory` (53 `ownerId` refs) — includes **stock priority** (rule 2:
   SUPPLIER-first now applies *within a shop*) and **rename product** (rule 4:
   the cascade transaction gains `shop_id` in every `WHERE`; renaming is
   per-shop, so branch A can call it "Rice 50kg" and branch B "Riz 50kg").
3. `sales` — the **price guard** (rule 1) reads the cost of the lot being sold,
   which is already shop-local once inventory is; verify both the per-piece and
   whole-carton guards in `recordSale`/`recordCartonSale`.
4. `stock-movements`, `expenses`, `withdrawals`, `payments`.
5. `external-contacts` (14 refs) — note a contact is now per-branch.
6. `consignments` — the two-shop model from §3.3.
7. `mini-settlements` (20 refs) — the hardest, because a mini's books are their
   own while the settlement lands on the employer's branch.
8. `dashboard` — per-shop cash position and the `all` rollup (§3.7). Alerts
   (`overdue_debtor`, `low_stock`, `pending_consignment`) become per-shop and
   should say which branch they are about.
9. `activity-logs` — inherits scoping from its six source tables for free; only
   the merge/`byType` counting needs a look.
10. `employments` — `shop_id` on hire, the transfer endpoints and their `409`
    precondition (§3.11.3). Termination must end org access immediately
    (§3.11.4) — assert it, since a stale `ActorContext` is the obvious way to
    get it wrong. `employee-roles` becomes **org-scoped** (`org_id`, no
    `shop_id`): a role survives both a branch transfer and an ownership
    transfer, because it belongs to the business.
11. `sync` — replay honours the per-item shop (§3.8).

Throughout, exactly two filter shapes exist (§3.10) —
`org_id = :orgId AND shop_id = :shopId` for one branch, `org_id = :orgId` for the
rollup. `owner_id` is gone from these tables, so a reference to it will not
compile; that is deliberate, and it makes Phase 4 a compiler-guided refactor
rather than a hunt. Person columns (`actor_id`, `supplier_user_id`, …) are
untouched — do not "helpfully" convert them.

The transfer test belongs here too: after `organizations.owner_user_id` changes,
every module must still read and write correctly. That is the assertion that
catches a forgotten `owner_id` filter (§3.12).

**Do not skip the specs.** Add `shops/shop-isolation.spec.ts` modelled on
`employments/supervisor-scope.spec.ts`: for each module, a two-shop fixture
asserting a read at shop A never returns a shop B row and a write at shop A never
mutates one. That file is the thing that makes a forgotten filter fail loudly
instead of quietly pooling two branches.

### Phase 5 — Dashboard (`feat/step-5-dashboard-shops`) — **DONE 2026-09-14**

> **Built:** `store/shop.store.ts` (a near-copy of `persona.store.ts`, mirroring
> into `lib/api.ts` the same way), `X-Shop-Id` + `X-Org-Id` on every request,
> `ShopSwitcher` in the sidebar — **rendering nothing at one branch**, so a
> single-shop merchant never learns the word — `AllShopsBanner` mounted app-wide,
> `queryClient.clear()` on every switch, `hooks/use-shop-scope.ts`, the write
> controls on `/inventory` and `/expenses` disabled under "All branches", the
> `/settings/business` page (business details, branch CRUD, make-default,
> close/reopen/delete, ownership transfer, incoming offers, EN/FR), and
> `NAV_SERVICE['/settings/business'] = 'shops.manage'`.
>
> The switcher paints from `/auth/me`, which already carries `organization`,
> `organizations`, `shops` and `defaultShopId` — no second round trip. The store
> also **prunes a stored selection that no longer exists** (a branch closed, a
> business handed over), which would otherwise 404 every request until someone
> cleared their browser storage.
>
> **Added since:** the branch picker in the hiring dialog (hidden at one
> branch), and the employee **Transfer** action on each employment card —
> propose, the employee accepts or declines, with the branch shown inline.
>
> **Finished 2026-09-14:**
> - **Per-branch figures.** `GET /dashboard/by-shop` returns period revenue,
>   profit, sales count and business cash per branch. It runs the
>   single-branch queries once per shop instead of a second GROUP BY version of
>   the cash math, so the rows always match what each branch shows on its own.
>   Rendered as a "By branch" card on `/dashboard` under All branches.
> - **Branch columns.** Branch column on `/sales`, `/expenses` and the
>   dashboard's recent sales, under All branches only.
> - **Inventory.** `/inventory/products` adds `shopBreakdown` (sellable pieces
>   per branch) under All branches, rendered as per-branch chips.
> - **Salary.** Payments carry `shopName`, looked up by id so a transferred
>   employee still sees the old branch's name. `/my-salary` labels a payment
>   with its branch only once the history spans more than one branch.
> - **Account deletion.** The four refusals carry a `code` (`OWNS_BUSINESS`,
>   `ACTIVE_EMPLOYMENT`, `UNRETURNED_STOCK`, `PENDING_HANDOVER`), and
>   `HttpExceptionFilter` passes it beside the translated message. `/settings`
>   shows guidance, plus a link to `/settings/business` for `OWNS_BUSINESS`.
>   Covered by `shops/branch-labels.spec.ts`.
>
> **Two leftovers from migration 034, found by live request and fixed.** Raw
> SQL, so the compiler never caught them:
> - `ownsOrganizationWithData` still ORed `owner_id` on `expenses` and
>   `withdrawals`, so every owner's account deletion returned a 500.
> - `SyncService` keyed the handovers channel on the dropped
>   `mini_settlements.owner_id`, so the inbox poll (`GET /sync/signal`) failed
>   on every call. The owner side now matches `org_id` against the
>   organizations the user owns.
>
> Verified live against the API: every endpoint the settings page drives
> (create / rename / make-default / list / refuse-delete-default), `All
> branches` reading 200 and writing `400 Select a shop for this action`, and the
> business endpoints including ownership history. Dashboard builds clean with
> `/settings/business` in the route manifest.

- `store/shop.store.ts`, a near-copy of `store/persona.store.ts`: key
  `ta_shop`, `setShopId` writing localStorage + `setShopId()` in `lib/api.ts`.
- `lib/api.ts` interceptor sets `X-Shop-Id`, reading localStorage on every
  request the way the persona header already does (so a switch in one tab is
  honoured in another).
- Shop switcher in the `(main)` sidebar, above the nav, with an **"All shops"**
  entry for owners. Hidden entirely when the user has one shop — a single-shop
  merchant must not pay any UI cost for a feature they do not use. `queryClient.clear()`
  on switch (§3.9).
- Under "All shops": every write control is disabled with a tooltip
  ("Pick a shop to record a sale"), matching the API's §3.6 refusal rather than
  letting the user discover it as a `400`.
- `/settings/business`: ownership transfer UI — nominate, show pending state,
  and a plain warning that it hands over debts, payroll and billing. The nominee
  sees the invite wherever employment invites already surface.
- `/settings` account deletion: surface the §3.13 refusals as guidance, not a
  toast — "Transfer your business before closing this account" with a link
  straight to the transfer screen.
- New `/settings/business` page for the organization (name, tax id, logo) and
  branch CRUD. `NAV_SERVICE['/settings/business'] = 'shops.manage'`. Labelled
  **Business / Entreprise**, never "organization" (§3.10).
- Dashboard KPIs, charts, and the sales/inventory/expenses tables gain a shop
  column or a shop label under "All shops".
- Hiring flow (`/employees`) gains a shop picker, defaulting to the current shop
  and hidden when there is one shop. The employee row shows its branch, plus a
  **Transfer** action (§3.11.3) that surfaces the `409` precondition as a plain
  sentence — "Amina has an open handover; settle it before moving her" — not a
  raw error toast.
- `/my-salary` shows every payment the employee is owed by their **current**
  employer, labelled with the branch it was earned at — a transfer (§3.11.3)
  keeps the employment row, so its history spans both branches. Access to a
  *past organization* ends completely (§3.11.4); the only question still open is
  whether salary survives that, which is §3.11.5's decision to make.
- Styling: `globals.css` tokens and `.btn`/`.card`/`.input` only — no shadcn
  classes, no brand hex literals (see `CLAUDE.md` → Dashboard Components).

### Phase 6 — Mobile (`feat/step-6-mobile-shops`) — **BUILT 2026-09-14, device QA pending**

> **Built:**
> - **Shop store.** `store/shop.store.ts` is fed from `/auth/me` by
>   `auth.store` on login and on every profile refresh, cleared on logout, and
>   hydrated at boot beside persona.
> - **Header.** Mirrored into `lib/api.ts` (`setShopId`); the interceptor sets
>   `X-Shop-Id` unless the request already names one. Only an owner who picked
>   a branch sends it. Employees never do: the API resolves their branch from
>   the employment, and an employee in Self mode must not carry the employer's
>   shop id onto their own books.
> - **No "All branches" on mobile, deliberately.** Every screen here writes.
> - **Switcher.** `components/ui/ShopSwitcher.tsx` in the home header, hidden
>   for employees and at one branch. It refuses to switch while offline mode is
>   on, because the cached product snapshot belongs to one branch.
> - **Offline queue (§3.8).** Sales, rejections and both expense kinds stamp
>   `shopId` at enqueue (the chosen branch, else the default; null for an
>   employee). `lib/sync.ts` `replayConfig()` pins it as `X-Shop-Id` on replay.
>   A row from a build that predates branches (no `shopId` key) replays into the
>   default branch, not the current selection. Tested in
>   `apps/mobile/__tests__/offline-shop-replay.test.ts` (7 cases), run with
>   `apps/api/node_modules/.bin/jest -c apps/mobile/jest.offline.config.js`.
> - **Receipts.** `lib/receipt-identity.ts` feeds all three receipt builders.
>   Receipts now print the business name, filling the gap where Employer mode
>   used to print only the employer's handle. At a multi-branch business, or for
>   an employee, they also print the branch name and address, in both the HTML
>   and the ESC/POS paths.
>
> **Not done:**
> - The business logo on receipts (the thermal path cannot print an image yet).
> - The shop's `receiptHeader`/`receiptFooter` (`/auth/me` does not carry them).

- `store/shop.store.ts` mirroring the dashboard's; `lib/api.ts` interceptor sets
  `X-Shop-Id` from the module-level mirror, same trick `_actingAs` uses to avoid
  the circular import.
- Shop switcher in the home header. Hidden for one shop; **hidden always for a
  mini employee**, who has exactly one shop by construction.
- `offline.store.ts` + `lib/sync.ts`: capture and replay `shopId` (§3.8). This is
  the single highest-risk item in the mobile phase — write a test for it.
- Receipts (`lib/receipt.ts`) print the organization's business name and logo
  above the shop's name/address/`receiptHeader`, instead of only the merchant's
  username. This is the first user-visible *benefit* of the
  feature beyond separation and worth shipping in the same release.
- EN/FR strings in `lib/i18n.ts` for both apps.

### Phase 7 — Docs, QA, release — **IN PROGRESS 2026-09-14**

> **Docs done:**
> - Root `CLAUDE.md` gained "Organizations & Branches" and the corrected rule 3
>   (debts unique on `(shop_id, owner_id, counterparty)`).
> - `apps/mobile/CLAUDE.md` gained the shop store and the offline branch rule.
> - `DEPLOYMENT.md` gained "Releasing multi-shop".
> - `PLAN.md` is the employees plan and has no multi-shop status to update.
>
> **API QA matrix: 40/40 checks passing** against the dev API and a real
> database, scripted, with throwaway `qa7_*` accounts. Covered every row below
> except those marked device/untested. The first run found one real bug:
> - **The bug.** Owner-performed rows store `actor_id = NULL` ("Self"), so after
>   an ownership transfer the new owner saw the founder's sales as their own.
> - **The fix.** `OrganizationsService.pinPreviousOwnerAsActor` writes the
>   previous owner's id into those NULLs inside the hand-over transaction.
> - **Scope.** For `sale_transactions`/`inventory_entries` it only touches rows
>   they held, since a mini's own rows are NULL too. `mini_settlements` is left
>   alone, because NULL is ambiguous there.
>
> **Mini QA: 13/13, and it found the biggest bug of the feature.** On the five
> holder tables, Phase 4 had replaced the `ownerId` filter with branch scope, so
> an owner and their mini pooled each other's stock:
> - the owner's list counted the mini's goods (20 instead of 15);
> - an owner sale deducted the lot the mini was holding;
> - the mini could sell the owner's shelf.
>
> **The fix.** `holderScope` / `holderCond` / `holderColumnsCond` / `isOnMyBooks`
> in `common/shop-scope.ts`, applied across about 60 reads, id checks and rename
> cascades in 12 modules. `shops/holder-scope.spec.ts` fails on any branch-only
> read of those tables. The 40-row matrix could not see it: none of its cases
> had a mini holding stock. Also covered now:
> - a transfer is refused (409) while the mini holds stock, and while a
>   handover awaits approval, then allowed once settled;
> - handover cash lands in the employment's branch only.
>
> **Transfer with staff: 13/13, after fixing what the holder fix exposed.**
> - **The problem.** With `owner_id` meaning "holder", a transfer that only
>   changed `owner_user_id` left the new owner reading nothing.
> - **The fix.** `rehomeBusiness` moves the business's person-keys (see the §3.12
>   note).
> - **Tested.** A business handed over mid-trade: the new owner sees the stock,
>   the sales (still attributed), the cash and the staff. The full employee's
>   next sale lands on the new owner's books, their salary history is intact,
>   the mini's handover is approved by the new owner, and the founder is locked
>   out.
>
> **Current totals:** API unit tests 239/239, matrix 40/40, minis 13/13,
> transfer-with-staff 13/13, holder reproduction clean.
>
> **Production migration rehearsal: identical before and after.** Real
> pre-branch data was created through the old API (the scenario is listed in
> `DEPLOYMENT.md`), then migrated 032–036 with the new code. Row counts and total
> stock were unchanged in every table, and every figure the six people see
> matched field for field.
>
> The rehearsal and a close read of the migrations found three problems before
> they could reach real data:
> - **Minis hired from an existing account.** 032 only moved the books of
>   accounts *created* as minis. An existing account hired SALES_ONLY kept its
>   books in its own business.
> - **Mini balances and consignments.** A mini's debt to the employer, the
>   counterparty pairing, the receiving side of their consignments and payments
>   against the mini's debt were never placed in the employer's business.
> - **035 deleted rows.** It removed "duplicate" quantity-discount rows.
>
> New migration **036** corrects the first two, only for lots received while the
> SALES_ONLY employment was open. It is idempotent and ends with an assertion.
> **035** now refuses instead of deleting, and **034** archives the dropped
> `owner_id` values into `owner_id_archive`. `apps/api/scripts/multishop-preflight.sql`
> is the read-only check to run on production first.
>
> **Former employee label built.** An anonymised account (`deleted_user_…`) is
> shown as "Former employee" where it acted for the business (sales, expenses,
> activity, rejections, employee pages) and "Closed account" where it was a
> counterparty (consignments, suppliers, salary employer). Helpers:
> `lib/person.ts` in both apps.
>
> **Not yet covered:**
> - **Device.** On-device mobile: branch switcher, offline sale in A replayed
>   while B selected, receipts printing business + branch.
> - **Browser.** Dashboard "All branches" labels, the "By branch" card,
>   `/my-salary` branch labels and the deletion guidance (needs a human to sign in).
> - **Not built.** An anonymised employee showing "Former employee": the API
>   renames them `deleted_user_…` and neither client maps that to a label.

- `CLAUDE.md`: an "Organizations & shops (branches)" section stating the §3.2
  rule (`shop_id` follows `owner_id`), the §3.10 rule (`org_id` on two tables
  only, never in a data query), the corrected business rule 3, and per-shop cash
  position. Update `PLAN.md` status.
- Manual QA matrix, on device and in the browser:

| Case | Expect |
|---|---|
| Existing account, never touched shops | Everything identical to before |
| Register new account | One business + one "Main Shop", both invisible in UI |
| Rename the business | New name on receipts at every branch |
| Create second shop | Switcher appears; new shop is empty |
| Same product name in both shops | Both allowed; stock does not pool |
| Sale in A | Absent from B's history, cash, top products |
| Withdrawal cap | Bounded by A's cash alone |
| Employee hired into B | Cannot read A; header spoof → 403 |
| Employee transferred A→B | Keeps pay, role, tenure; accepts before it applies |
| Transfer with open mini cycle | Refused, 409, readable reason |
| Transferred employee (A→B) opens the app | Scoped to B; branch A invisible, including their own past sales there |
| Employee's salary after a transfer | Full history across both branches — the employment row survived |
| Employee accepts invite from another employer | Must terminate first (unchanged) |
| Mini employee | Unchanged flow; handover returns to employment's shop |
| Offline sale in A, reconnect while B selected | Lands in A |
| "All shops" | Rollup correct; every write control disabled |
| Archive a shop | History readable, writes refused |
| Transfer ownership to a manager | Their employment auto-terminates; they act as OWNER |
| Old owner after transfer | Loses org access; their sales history intact and attributed |
| Owner deletes while owning a trading org | Refused, told to transfer first |
| Owner deletes an empty never-traded org | Allowed |
| Full employee deletes with open employment | Refused, told to leave the job first |
| Mini deletes with unreturned stock | Refused; after handover, allowed |
| Employee anonymised | Sales/handovers/inventory intact; shows "Former employee" |
| Employee terminated, then signs in | Sees nothing from that org — no sales, no handovers |
| Employee rehired by a different org | Sees only the new org; old one stays invisible |
| Former owner after transfer | No access; their `actor_id` rows still attributed |
| Ownership history | Shows founder → new owner with dates |
| Unpaid salary at deletion | Warned, not blocked; salary rows survive |

- Release: API deploy runs migration 032 before the new code serves traffic
  (`DEPLOYMENT.md`). The mobile app needs no forced update — an old install sends
  no `X-Shop-Id` and lands on the default shop by §3.5 rule 3 — but bump
  `MOBILE_ANDROID_LATEST_*` after the Play release so the update banner offers it.

---

## 5. Open questions to settle before Phase 4

1. **Can stock move between branches?** Not in this plan. A transfer is
   genuinely a new operation (an internal consignment, or a `StockMovement` pair
   with a `TRANSFER_OUT`/`TRANSFER_IN` type) and merchants will ask for it within
   a week of shipping. Deciding now costs an hour; retrofitting it after the
   books are per-branch costs a migration. Recommend: design the type now, build
   it as a fast follow.
2. ~~**Can one employee work at two branches?**~~ **Settled: no.** One open
   employment, one shop, one employer — see §3.11. Moving branch under the same
   employer is a transfer (§3.11.3); changing employer is the existing
   termination flow (§3.11.2). What still needs a decision is the §3.11.3
   precondition list: *which* unsettled states block a transfer beyond an open
   mini handover cycle.
3. ~~**Transferring ownership of a business.**~~ **Settled: v1 ships it** —
   §3.12, built in Phase 3, with account deletion gated on it (§3.13.2). What
   remains open is narrower: should a *pending* transfer freeze anything (new
   hires, withdrawals) while it awaits acceptance? Recommendation: no — the
   business must keep trading, and the nominee is accepting a live business, not
   a frozen one.
4. ~~**Per-shop exchange rates?**~~ **Settled: the rate is per _business_**
   (migration 037, 2026-09-16). A branch never sets its own — a franc is worth
   the same in both shops — but the rate is no longer global either. Until 037
   `exchange_rates` held one row for the entire database and `getRate()` was
   `find({ take: 1 })`, so every account on the platform shared one rate and the
   last merchant to save one moved everyone else's books. It is now keyed on
   `org_id` (UNIQUE), read through `ActorContext.orgId`, so an employee reads
   their employer's rate. The migration seeds every business with the old global
   figures, so nobody's rate changes on deploy day.
5. **Does the owner want consolidated *debt* to a shared supplier?** §3.4 says
   no, debts are per-branch. This is the decision most likely to be wrong; ask
   the merchant directly, since reversing it later means merging rows.

## 6. Rollback

Phases 1–3 are additive and reversible **with one caveat**: `pnpm
migration:revert` drops the columns and the tables, and `down()` can rebuild
`owner_id` from `organizations.owner_user_id` — but only while no ownership
transfer (§3.12) has happened. After the first transfer that mapping no longer
describes who owned the rows when they were written, and the revert is lossy. From phase 4 the data is genuinely multi-shop and revert means
losing the branch attribution, so **the migration's `down()` is a
development-only escape hatch** — say so in a comment at the top of the file, the
way a one-way door deserves.
