# Multi-shop release: features and test guide

What this release adds, then what to check by hand. The design is in
`MULTI_SHOP_PLAN.md`; the deploy steps are in `DEPLOYMENT.md`.

## Features added

### Businesses and branches
1. Every account has a **business** with a default branch ("Main Shop"). A
   merchant with one shop sees no change: no switcher, no new wording.
2. **Several branches per business.** Each branch has its own stock, sales,
   cash position, expenses, withdrawals, debts and staff.
3. **Business settings** at `/settings/business`:
   - edit the business name, tax ID and logo;
   - add, rename or close a branch, and choose the default one;
   - reopen a closed branch, or delete a branch that has no records.
4. **Closed branches**: history stays readable, nothing new can be recorded.
5. **"All branches" view** (dashboard, owners only). It is read-only; every
   write button is disabled, with a banner explaining why.

### Dashboard
6. **Branch switcher** in the sidebar (hidden at one branch).
7. **Under "All branches":**
   - a "By branch" card on the dashboard (sales, revenue, profit and cash per
     branch);
   - a Branch column on sales, expenses and recent sales;
   - stock split per branch on inventory.
8. **Hiring into a branch**, and **moving an employee** to another branch. The
   employee must accept the move.
9. **`/my-salary`** labels each payment with the branch it was earned at, once
   the history spans more than one branch.
10. **Account closing guidance**: when closing is refused, `/settings` explains
    why (and links to the business transfer when you still own a business).

### People
11. **Employees are tied to one branch.** An employee cannot read or write
    another branch.
12. **Moving an employee** keeps their pay, role and history. It is refused
    while a mini still holds stock or has a handover waiting.
13. **Ownership transfer**: offer the business to another account, who
    accepts. They take over everything: stock, sales, cash, staff, payroll,
    and the minis' balances. The previous owner loses access, and past sales
    stay credited to whoever made them.
14. **Leaving a business ends access to it**, including your own past sales
    there.
15. **Closed accounts are named by role**: "Former employee" (sales,
    rejections, expenses, activity, employee pages) or "Closed account"
    (suppliers, consignments, salary payer), instead of `deleted_user_…`.

### Mobile
16. **Branch switcher** on the home screen, for owners with more than one
    branch. It is hidden for employees, and there is no "All branches" on
    mobile.
17. **Offline actions keep their branch**: a sale, rejection or expense
    recorded offline syncs into the branch it was made in, even if another
    branch is selected by then.
18. **Switching branch is blocked while offline mode is on**, because the
    offline stock list belongs to one branch.
19. **Receipts** print the business name and, at a multi-branch business, the
    branch name and address.

### Correctness and data safety
20. **Owner and mini stock are kept apart**: an owner cannot see, sell or
    adjust stock a mini is holding, and a mini cannot sell the owner's stock.
21. **Migrations keep all existing data.** They were rehearsed on real
    pre-branch data: row counts, stock and every figure were identical after
    migrating.
22. **Migration 036** puts minis' stock, sales, debts and consignments in the
    employer's business, including minis hired from an existing account.
23. **Safety nets**:
    - migration 035 stops instead of deleting duplicates;
    - migration 034 archives the columns it drops (`owner_id_archive`);
    - a read-only preflight check (`apps/api/scripts/multishop-preflight.sql`)
      runs on production first.

---

## What to test

**Test accounts** (local dev only; password `QaSeven!2026x`):

| Account | Use it for |
|---|---|
| `qa7_browser_mu1bveg4@example.test` | Owner with two branches ("Main Shop", "Kasa-Vubu"), sales and expenses in both |
| `qa7_browseremp_mu1bveg4@example.test` | Employee who was moved between those branches, with salary in both |
| Any older account of yours | A merchant who never touched branches |

### A. Nothing changed for a single-shop merchant
- [ ] Sign in with an existing account (dashboard and app). Stock, sales, cash,
      suppliers and debtors look exactly as before.
- [ ] No branch switcher and no "All branches" anywhere.
- [ ] Recording a sale, an expense and receiving stock all work as before.

### B. Branches (dashboard, as the owner with two branches)
- [ ] The sidebar switcher shows "Main Shop", "Kasa-Vubu" and "All branches".
- [ ] Switch to Kasa-Vubu: stock, sales and cash show only that branch.
- [ ] Switch back to Main Shop: the other branch's figures disappear.
- [ ] `/settings/business`: add a branch. It appears in the switcher and is
      empty.
- [ ] Close a branch: its history is still visible, and recording anything
      there is refused.
- [ ] Reopen it: recording works again.

### C. "All branches" view
- [ ] A yellow banner explains the view is read-only.
- [ ] Add product, receive stock and add expense are disabled.
- [ ] The dashboard has a "By branch" card, and its rows add up to the cards
      above.
- [ ] Sales and expenses tables have a Branch column. Recent sales on the
      dashboard too.
- [ ] Inventory shows stock per branch under each product (e.g.
      "Main Shop: 30 · Kasa-Vubu: 12").

### D. Employees
- [ ] Hire someone, choosing the branch in the hiring dialog.
- [ ] Sign in as that employee: they see only their branch.
- [ ] Move them to another branch (Transfer on the employee card). Nothing
      changes until the employee accepts; after accepting they see the new
      branch, with the same role and pay.
- [ ] Sign in as `qa7_browseremp…` and open `/my-salary`: each payment shows
      the branch it was earned at.

### E. Mini employees and stock separation
- [ ] Give stock to a mini. The owner's stock goes down by that amount and does
      not count the mini's stock.
- [ ] As the owner, try to sell more than you hold: it is refused. It must not
      take from the mini's stock.
- [ ] As the mini, the stock list shows only what you were given.
- [ ] Try to move the mini to another branch while they hold stock: refused
      with a clear message.
- [ ] The mini sells and hands over; the owner approves. The cash appears in
      that branch only. Moving the mini now works.

### F. Ownership transfer
- [ ] As an owner with staff, offer the business to another account
      (`/settings/business`).
- [ ] As that account, accept the offer.
- [ ] The new owner sees the stock, sales, cash, staff and payroll.
- [ ] Past sales still show who made them ("By …" / "Self").
- [ ] An employee's next sale lands on the new owner's books.
- [ ] A mini's handover is approved by the new owner, and the cash appears.
- [ ] The previous owner can no longer see the business.
- [ ] Ownership history shows both owners with dates.

### G. Closing an account
- [ ] As an owner with a trading business, try "Delete my account" in
      `/settings`. It is refused with an explanation and a link to hand over
      the business (not an error message).
- [ ] As an employee with an active job, try it: refused, "leave your job
      first".
- [ ] Check French too: switch the language and repeat one refusal.

### H. Mobile app
- [ ] Sign in as the two-branch owner: the branch chip shows on the home
      screen.
- [ ] Switch branch: stock and sales refresh to that branch.
- [ ] Sign in as an employee or a mini: no branch chip.
- [ ] **Offline sync** (the important one):
  - [ ] turn on offline mode while in Kasa-Vubu, then record a sale and an
        expense;
  - [ ] try to switch branch: blocked with a message;
  - [ ] go back online, switch to Main Shop, and let the queue sync;
  - [ ] on the dashboard, the sale and expense are in Kasa-Vubu, not Main Shop.
- [ ] Print or share a receipt at a two-branch business: it shows the business
      name, branch name and address.
- [ ] Print a receipt as a single-shop merchant: it looks as before.

### I. Former employee / Closed account labels
No anonymised account exists on dev yet (it takes 7 days after deletion).
Ask for a test one to be created, then check:
- [ ] Sales, rejected sales, expenses and activity show "Former employee"
      instead of `deleted_user_…`.
- [ ] The employee list and employee page show "Former employee".
- [ ] Consignments and product history show "Closed account" for a closed
      counterparty.

### J. Before releasing to production
- [ ] Run the read-only preflight on production:
      `psql "$DATABASE_URL" -f apps/api/scripts/multishop-preflight.sql`.
      Section 1 must be all zeros; save section 2.
- [ ] Back up the production database.
- [ ] Deploy with migrations 032–036, following `DEPLOYMENT.md`.
- [ ] Re-run the section 2 counts and compare with the saved output.
- [ ] Sign in as a real merchant and check that everything looks unchanged.
