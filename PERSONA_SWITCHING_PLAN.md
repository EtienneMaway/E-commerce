# Persona Switching — Implementation Plan

## Goal

Generalise the existing "Acting on behalf of @employer" pill into a **persona switcher** so a user with an active employment can flip between two clean lenses:

| Persona | When available | What changes |
|---------|----------------|--------------|
| **Self** (default) | always | Regular owner dashboard — my own books. Includes my supplier debts, debtor credits, sales, expenses, exactly as the app worked before employees were added. |
| **Employer @X** | only when `user.activeEmployment` is set | All data scopes to the employer's books. As today's employee mode, but now opt-in via the switcher rather than forced. |

**Hard rule:** never mix self data with employer data on the same screen. The toggle is a clean cut. React Query cache is invalidated on switch so no stale data bleeds across.

**Default = Self.** Even users with an active employment land on Self after login. They flip to Employer when they want to act on the employer's books.

---

## Out of scope (rejected designs)

- "Supplier-of @X" / "Debtor-of @Y" relationship lenses. Confirmed unnecessary — those data slices live inside the regular Self dashboard already.
- Server-side write-impersonation for suppliers/debtors. Only employees get write rights on someone else's books.

---

## Mechanism

### Backend

`apps/api/src/common/guards/jwt-auth.guard.ts` reads a new `X-Acting-As: self | employer` header and resolves `ActorContext` accordingly:

| Header | `effectiveOwnerId` | `tier` | `employment` |
|--------|--------------------|--------|--------------|
| `self` (explicit) | `user.id` | `OWNER` | `null` |
| `employer` and active employment exists | `employment.employerId` | `FULL_EMPLOYEE` or `MINI_EMPLOYEE` | the row |
| `employer` but no active employment | `user.id` | `OWNER` | `null` (header ignored) |
| absent (legacy clients) | as today: employer if employed, else self | as today | as today |

Header *absence* preserves today's behaviour so the mobile app — which hasn't been taught to send the header yet — keeps working. Only an explicit `self` value triggers the new self-override-while-employed path.

### Frontend

- `apps/dashboard/store/persona.store.ts` — zustand store, persisted in `localStorage['ta_persona']`. Default `{ kind: 'self' }`.
- `apps/dashboard/lib/api.ts` — interceptor adds `X-Acting-As: self | employer` to every request. Module-level `_persona` updated by the store, mirrors the existing `_token` pattern.
- `apps/dashboard/components/ui/PersonaSwitcher.tsx` — dropdown that only renders when `user.activeEmployment` is set. On change: updates store + clears React Query cache.
- `apps/dashboard/app/(main)/layout.tsx` — replaces the static "Acting on behalf of" pill with the switcher; `isEmployee` derives from persona, not `user.activeEmployment`.

---

## Phases

### Part 1 — Toggle wiring (backend + switcher) — **building now**
Goal: a working Self/Employer toggle. Default Self. All API responses correctly scoped.

- Backend: `JwtAuthGuard` honours `X-Acting-As`.
- Frontend: persona store, interceptor header, switcher UI, layout reactivity, i18n.
- React Query cache cleared on switch.
- Self mode for an employed user shows their own books exactly like a non-employee.
- Employer mode behaviour identical to today.

### Part 2 — Polish (deferred until Part 1 is tested)
- Visual affordances: clearer banner during Employer mode (already partially there).
- Auto-reset to Self if `activeEmployment` disappears (e.g. termination approved).
- Activity feed banner reflects current persona explicitly.
- Optional: persist a "last used" persona per session vs always-Self default.
- Optional: URL sync (`?as=employer`).
- Mobile parity (deferred to its own task).

---

## Acceptance criteria (Part 1)

- [ ] User with no active employment sees no switcher and no behaviour change.
- [ ] User with an active employment sees a switcher in the topbar with two options: Self, Employer @X. Default Self after login.
- [ ] Switching to Employer scopes every API call to the employer's books — same as today's employee mode.
- [ ] Switching back to Self scopes every API call to the user's own books — supplier debts / debtor credits / sales / expenses all reflect their personal data.
- [ ] No request data bleeds across personas (cache invalidated on switch).
- [ ] Persona persists across reloads.
- [ ] Owner-only nav items (Pricing / Withdrawals / Employees / Settings) are visible in Self mode and hidden in Employer mode, regardless of whether the user has an active employment.
- [ ] Routes that today block employees (`@AllowedFor('OWNER')`) accept the user when they're in Self mode, even if they have an active employment.

---

## Risks / edge cases

- **Stale React Query data on switch.** Mitigated by `queryClient.clear()` in the switcher's onChange.
- **Persona persisted from a now-terminated employment.** Hydration validates persona against `user.activeEmployment` and falls back to Self if mismatched.
- **Initial /auth/me request before persona hydrates.** Interceptor reads from localStorage as a fallback so the very first request is correct.
- **Mobile app.** Not yet sending `X-Acting-As` — backend default `self` keeps mobile employees broken until mobile is updated. Decision for later: either keep mobile in legacy "always-employer" mode via a second header (`X-Legacy-Employee-Auto: true`), or update mobile in lockstep. Tracking note in `.task/` if needed.
