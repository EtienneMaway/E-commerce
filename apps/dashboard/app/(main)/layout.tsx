'use client';

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import { useAuthStore } from '../../store/auth.store';
import { usePersonaStore } from '../../store/persona.store';
import { useQuery } from '@tanstack/react-query';
import { authApi } from '../../lib/api';
import { QK } from '../../lib/query-keys';
import { isAuthError } from '../../lib/utils';
import { useT } from '../../lib/i18n';
import { KmbLogo } from '../../components/ui/KmbLogo';
import { UserMenu } from '../../components/ui/UserMenu';
import { PersonaSwitcher } from '../../components/ui/PersonaSwitcher';
import { AllShopsBanner, ShopSwitcher } from '../../components/ui/ShopSwitcher';
import { OrgBadge } from '../../components/ui/OrgBadge';
import { useShopStore } from '../../store/shop.store';
import { PersonaBanner } from '../../components/ui/PersonaBanner';
import { ConfirmProvider } from '../../components/ui/ConfirmDialog';
import { ToastProvider } from '../../components/ui/Toast';
import { usePermissions } from '../../lib/permissions';
import { NAV_SERVICE, serviceForPath } from '../../lib/nav-services';
import { RouteGuard } from '../../components/ui/RouteGuard';
import { AppProviders } from './app-providers';
import { Button } from '../../components/ui/Button';
import './sidebar.css';

const NAV_ICONS = [
  <svg key="dashboard" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/>
    <rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>
  </svg>,
  <svg key="inventory" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/>
    <polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>
  </svg>,
  <svg key="movements" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <line x1="12" y1="20" x2="12" y2="10"/>
    <line x1="18" y1="20" x2="18" y2="4"/>
    <line x1="6" y1="20" x2="6" y2="16"/>
  </svg>,
  <svg key="suppliers" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>
    <polyline points="9 22 9 12 15 12 15 22"/>
  </svg>,
  <svg key="debtors" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/>
    <path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/>
  </svg>,
  <svg key="sales" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/>
  </svg>,
  <svg key="consignments" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 014-4h14"/>
    <polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 01-4 4H3"/>
  </svg>,
  <svg key="external-contacts" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/>
    <line x1="18" y1="8" x2="23" y2="13"/><line x1="23" y1="8" x2="18" y2="13"/>
  </svg>,
  <svg key="expenses" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
    <polyline points="14 2 14 8 20 8"/>
    <line x1="9" y1="13" x2="15" y2="13"/>
    <line x1="9" y1="17" x2="15" y2="17"/>
  </svg>,
  <svg key="withdrawals" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <rect x="2" y="6" width="20" height="12" rx="2"/>
    <circle cx="12" cy="12" r="2.5"/>
    <path d="M6 12h.01M18 12h.01"/>
  </svg>,
  <svg key="settings" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/>
  </svg>,
  <svg key="employees" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/>
    <path d="M22 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/>
  </svg>,
  <svg key="pricing" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <path d="M20.59 13.41l-7.17 7.17a2 2 0 01-2.83 0L2 12V2h10l8.59 8.59a2 2 0 010 2.82z"/>
    <line x1="7" y1="7" x2="7.01" y2="7"/>
  </svg>,
  <svg key="activity" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>
  </svg>,
  <svg key="my-salary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <rect x="2" y="6" width="20" height="12" rx="2"/>
    <circle cx="12" cy="12" r="3"/>
    <path d="M7 12h.01M17 12h.01"/>
  </svg>,
  <svg key="branch-transfers" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <path d="M3 7h13l-3-3"/><path d="M21 17H8l3 3"/>
  </svg>,
  <svg key="pending-out" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <rect x="3" y="8" width="18" height="13" rx="2"/>
    <path d="M7 8V6a5 5 0 0 1 10 0v2"/>
    <path d="M12 13v3"/>
  </svg>,
  <svg key="custody" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4">
    <path d="M12 2l8 3v6c0 4.5-3.2 8.6-8 11-4.8-2.4-8-6.5-8-11V5z"/>
    <path d="M9 11.5l2 2 4-4"/>
  </svg>,
];

interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon: React.ReactElement;
}
interface NavGroupNode {
  readonly id: string;
  readonly label: string;
  readonly icon: React.ReactElement;
  readonly items: readonly NavItem[];
}
type NavNode = NavItem | NavGroupNode;
const isGroup = (n: NavNode): n is NavGroupNode => 'items' in n;

const OPEN_GROUPS_KEY = 'kmb_nav_open_groups';

function readOpenGroups(): string[] {
  try {
    const raw = localStorage.getItem(OPEN_GROUPS_KEY);
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function NavLink({ item, active, nested = false }: { item: NavItem; active: boolean; nested?: boolean }) {
  return (
    <Link
      href={item.href}
      className={`nav-link group ${nested ? 'nav-link-nested' : ''} ${active ? 'is-active' : ''}`}
      aria-current={active ? 'page' : undefined}
    >
      {active && <span className="nav-link-bar" />}
      <span className="nav-link-icon">{item.icon}</span>
      <span className="truncate">{item.label}</span>
    </Link>
  );
}

function NavGroup({ group, activeHref }: { group: NavGroupNode; activeHref: string | undefined }) {
  const containsActive = group.items.some((i) => i.href === activeHref);
  const [open, setOpen] = useState<boolean>(() => containsActive || readOpenGroups().includes(group.id));

  // Navigating into a folded group (a link, a typed URL) unfolds it.
  useEffect(() => {
    if (containsActive) setOpen(true);
  }, [containsActive]);

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    try {
      const set = new Set(readOpenGroups());
      if (next) set.add(group.id);
      else set.delete(group.id);
      localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify([...set]));
    } catch {
      /* storage blocked — the group still toggles for this visit */
    }
  };

  return (
    <div className={`nav-group ${open ? 'is-open' : ''} ${containsActive ? 'has-active' : ''}`}>
      <Button variant="plain" type="button" onClick={toggle} className="nav-link nav-group-head group" aria-expanded={open}>
        <span className="nav-link-icon">{group.icon}</span>
        <span className="flex-1 text-left truncate">{group.label}</span>
        {!open && containsActive && <span className="nav-group-dot" aria-hidden />}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="nav-group-chevron w-3.5 h-3.5">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </Button>
      <div className="nav-group-body">
        <div className="nav-group-inner">
          {group.items.map((item, i) => (
            <div key={item.href} style={{ ['--i' as string]: i }} className="nav-group-item">
              <NavLink item={item} active={item.href === activeHref} nested />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function UserAvatar({ username }: { username: string }) {
  const initials = username.slice(0, 2).toUpperCase();
  return (
    <div
      className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0"
      style={{
        background: 'var(--brand-gradient)',
        color: '#fff',
        boxShadow: '0 2px 8px rgba(var(--primary-rgb),0.4)',
      }}
    >
      {initials}
    </div>
  );
}

function MainShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { token, user, hydrate, logout, setUser } = useAuthStore();
  // Select the actions, never the whole store: `useShopStore()` returns a new
  // object on every `set()`, so an effect depending on it re-runs after its own
  // `setContext` and loops ("Maximum update depth exceeded").
  const hydrateShop = useShopStore((s) => s.hydrate);
  const setShopContext = useShopStore((s) => s.setContext);
  const shopCount = useShopStore((s) => s.shops.length);
  const persona = usePersonaStore();
  const t = useT();
  const [hydrated, setHydrated] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [isMobile, setIsMobile] = useState(false);

  // Track screen size to differentiate mobile/desktop behavior
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const handler = (e: MediaQueryListEvent | MediaQueryList) => {
      setIsMobile(e.matches);
      if (e.matches) setSidebarOpen(false); // default closed on mobile
    };
    handler(mq);
    mq.addEventListener('change', handler as (e: MediaQueryListEvent) => void);
    return () => mq.removeEventListener('change', handler as (e: MediaQueryListEvent) => void);
  }, []);

  // The persona switcher decides which books the user is currently viewing.
  // - Self: full owner nav, scoped to the user's own books.
  // - Employer: hide owner-only entries (pricing, employees, withdrawals,
  //   settings) since those don't apply when acting on someone else's books.
  // The user only counts as an employee for the nav-gating purpose when (a)
  // they have an active employment AND (b) they've explicitly switched to it.
  const isEmployee = !!user?.activeEmployment && persona.kind === 'employer';
  const hasEmployment = !!user?.activeEmployment;
  const { canAny, can } = usePermissions();

  // A second, finer filter on top of the persona rule above: the employer's role
  // decides which of the remaining entries this employee actually sees. Entries
  // mapped to `null` in NAV_SERVICE are always shown — see that file.
  const permitted = (href: string): boolean => {
    const required = NAV_SERVICE[href];
    if (required === null || required === undefined) return true;
    return canAny(...(Array.isArray(required) ? required : [required]));
  };

  const icon = (key: string): React.ReactElement =>
    NAV_ICONS.find((i) => i.key === key) ?? NAV_ICONS[0];

  // Grouped so the drawer stays short: related pages fold under one heading
  // that drops down on click. Items are filtered by persona and role exactly as
  // before; a group left with one entry renders as a plain link, and an empty
  // one disappears.
  const NAV_TREE: NavNode[] = [
    { href: '/dashboard', label: t.nav.dashboard, icon: icon('dashboard') },
    {
      id: 'stock',
      label: t.nav.groupStock,
      icon: icon('inventory'),
      items: [
        { href: '/inventory', label: t.nav.inventory, icon: icon('inventory') },
        { href: '/inventory/movements', label: t.nav.movements, icon: icon('movements') },
        { href: '/sales', label: t.nav.sales, icon: icon('sales') },
        // Owner (custody.manage) appoints/settles; a custodian (custody.hold)
        // sees their own volume — the page branches on which.
        { href: '/custody', label: t.nav.custody, icon: icon('custody') },
        // Meaningless at a one-branch business, so the owner sees it only once
        // there is a second branch. A custodian always sees it; `permitted`
        // limits it to the owner and the person in charge.
        ...(shopCount > 1 || !can('custody.manage')
          ? [{ href: '/branch-transfers', label: t.nav.branchTransfers, icon: icon('branch-transfers') }]
          : []),
        // Goods already taken off the shelf for gives and branch sends that the
        // other side hasn't answered yet. Shown to whoever can give or send.
        ...(can('consignments.send') || can('custody.manage') || can('custody.hold')
          ? [{ href: '/pending-out', label: t.nav.pendingOut, icon: icon('pending-out') }]
          : []),
        { href: '/pricing', label: t.nav.pricing, icon: icon('pricing') },
      ],
    },
    {
      id: 'partners',
      label: t.nav.groupPartners,
      icon: icon('debtors'),
      items: [
        { href: '/suppliers', label: t.nav.suppliers, icon: icon('suppliers') },
        { href: '/debtors', label: t.nav.debtors, icon: icon('debtors') },
        { href: '/consignments', label: t.nav.consignments, icon: icon('consignments') },
        { href: '/external-contacts', label: t.nav.externalContacts, icon: icon('external-contacts') },
      ],
    },
    {
      id: 'money',
      label: t.nav.groupMoney,
      icon: icon('withdrawals'),
      items: [
        { href: '/expenses', label: t.nav.expenses, icon: icon('expenses') },
        // Never delegatable — owner's own books only.
        ...(isEmployee ? [] : [{ href: '/withdrawals', label: t.nav.withdrawals, icon: icon('withdrawals') }]),
        // The profit minis hand over — its own drawer, withdrawn separately.
        ...(isEmployee ? [] : [{ href: '/mini-profits', label: t.nav.miniProfits, icon: icon('withdrawals') }]),
        ...(hasEmployment ? [{ href: '/my-salary', label: t.nav.mySalary, icon: icon('my-salary') }] : []),
      ],
    },
    {
      id: 'team',
      label: t.nav.groupTeam,
      icon: icon('employees'),
      items: [
        // Delegatable: shown to an employee whose role grants it.
        { href: '/employees', label: t.nav.employees, icon: icon('employees') },
        { href: '/activity', label: t.nav.activity, icon: icon('activity') },
      ],
    },
    ...(isEmployee ? [] : [{ href: '/settings', label: t.nav.settings, icon: icon('settings') }]),
  ];

  const NAV: NavNode[] = NAV_TREE.flatMap((node): NavNode[] => {
    if (!isGroup(node)) return permitted(node.href) ? [node] : [];
    const items = node.items.filter((i) => permitted(i.href));
    if (items.length === 0) return [];
    if (items.length === 1) return [items[0]];
    return [{ ...node, items }];
  });

  // Longest matching href wins, so '/inventory/movements' doesn't also light
  // up '/inventory'.
  const activeHref = NAV.flatMap((n) => (isGroup(n) ? n.items : [n]))
    .map((i) => i.href)
    .filter((h) => pathname === h || (h !== '/dashboard' && pathname.startsWith(h + '/')))
    .sort((a, b) => b.length - a.length)[0];

  // Hiding a nav entry is not a boundary — a typed URL, a stale bookmark or a
  // link would still land on the page and fire queries the API refuses. Guarding
  // here rather than in each page keeps one implementation and covers dynamic
  // routes (`/suppliers/[id]` inherits `/suppliers`) for free.
  const routeService = serviceForPath(pathname);
  const routeAllowed =
    routeService === null ||
    routeService === undefined ||
    canAny(...(Array.isArray(routeService) ? routeService : [routeService]));


  useEffect(() => {
    hydrate();
    persona.hydrate();
    hydrateShop();
    setHydrated(true);
    // hydrate refs are stable from zustand; safe to omit from deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrate]);

  // Auto-reset persona to self if the employment is no longer present (e.g.
  // termination approved while the user had 'employer' persisted).
  useEffect(() => {
    if (persona.kind === 'employer' && !user?.activeEmployment) {
      persona.setKind('self');
    }
  }, [persona, user?.activeEmployment]);

  useEffect(() => {
    if (hydrated && !token) router.replace('/login');
  }, [hydrated, token, router]);

  // Session check. Previously a bare promise whose .catch() logged the user out
  // on ANY failure — so a slow link (10s axios timeout) signed people out
  // mid-session. Now: retried with backoff, and only a real 401/403 ends the
  // session. A network failure leaves the existing session alone.
  const { data: me, error: meError } = useQuery({
    queryKey: QK.me,
    queryFn: () => authApi.me(),
    enabled: hydrated && !!token,
    retry: (failureCount, err) => !isAuthError(err) && failureCount < 3,
    // Short, because this response carries the employee's granted services: an
    // employer opening or closing a feature should land on the next refresh or
    // tab focus, not up to five minutes later.
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    if (me) setUser(me);
  }, [me, setUser]);

  // `/auth/me` carries the business and the branches this account can see, so
  // the switcher paints on first load rather than after a second round trip.
  // It also prunes a stored selection that no longer exists — a branch closed,
  // or a business handed over — which would otherwise 404 every request.
  useEffect(() => {
    if (!me) return;
    setShopContext({
      shops: me.shops ?? [],
      organizations: me.organizations ?? [],
      organization: me.organization ?? null,
    });
  }, [me, setShopContext]);

  useEffect(() => {
    if (meError && isAuthError(meError)) {
      logout();
      router.replace('/login');
    }
  }, [meError, logout, router]);

  // Close sidebar on route change (mobile only)
  useEffect(() => { if (isMobile) setSidebarOpen(false); }, [pathname, isMobile]);

  if (!hydrated) return null;

  return (
    <ConfirmProvider>
    <ToastProvider>
    <div className="flex min-h-screen" style={{ background: 'var(--background)' }}>

      {/* ─── Top bar (always visible; acts as the global navbar) ────── */}
      <div
        className="fixed top-0 inset-x-0 z-40 flex items-center gap-3 px-4 h-14"
        style={{ background: 'var(--sidebar)', borderBottom: '1px solid rgba(var(--sidebar-fg-rgb),0.08)' }}
      >
        <Button variant="plain"
          onClick={() => setSidebarOpen((o) => !o)}
          className="p-2 rounded-lg flex-shrink-0 transition-colors"
          style={{ color: 'rgba(var(--sidebar-fg-rgb),0.7)' }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'rgba(var(--sidebar-fg-rgb),0.08)'; }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent'; }}
          aria-label={sidebarOpen ? 'Close menu' : 'Open menu'}
        >
          {sidebarOpen ? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5">
              <line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/>
            </svg>
          )}
        </Button>
        {!sidebarOpen && (
          <div className="flex items-center gap-2">
            <KmbLogo size={28} />
            <span className="text-sm font-bold" style={{ color: 'var(--sidebar-fg)' }}>KMB</span>
          </div>
        )}
        {/* The band's empty middle: whose books this is. `flex-1` centres it
            between the logo and the controls at every width, and it collapses
            to nothing (min-w-0 + truncate inside) rather than pushing them. */}
        <div className="flex-1 flex justify-center min-w-0">
          <OrgBadge />
        </div>
        <div className="flex items-center gap-3">
          <PersonaSwitcher />
          <UserMenu />
        </div>
      </div>

      {/* ─── Sidebar overlay (mobile only) ──────────────────────────── */}
      {sidebarOpen && isMobile && (
        <div
          className="fixed inset-0 z-40"
          style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(2px)' }}
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* ─── Sidebar ─────────────────────────────────────────────────────── */}
      <aside
        className={`${isMobile ? 'fixed inset-y-0 left-0 z-50' : 'sticky top-0 h-screen self-start flex-shrink-0'} flex flex-col overflow-hidden transition-all duration-300 ease-in-out ${isMobile ? (sidebarOpen ? 'translate-x-0' : '-translate-x-full') : 'translate-x-0'}`}
        style={{
          width: !isMobile && !sidebarOpen ? 0 : 240,
          paddingTop: isMobile ? 0 : 56,
          background: 'var(--sidebar)',
          borderRight: isMobile || sidebarOpen ? '1px solid rgba(var(--sidebar-fg-rgb),0.05)' : '0 solid transparent',
        }}
      >
        {/* Gradient accent at top */}
        <div
          className="absolute inset-x-0 top-0 h-48 pointer-events-none"
          style={{
            background: 'radial-gradient(ellipse at 60% 0%, rgba(var(--primary-rgb),0.2) 0%, transparent 70%)',
          }}
        />

        {/* Logo */}
        <div className="relative px-5 pt-6 pb-5">
          <div className="flex items-center gap-3">
            <div className="flex-shrink-0" style={{ filter: 'drop-shadow(0 4px 12px rgba(var(--primary-rgb),0.45))' }}>
              <KmbLogo size={36} />
            </div>
            <div>
              <div className="text-sm font-bold leading-tight tracking-tight" style={{ color: 'var(--sidebar-fg)' }}>KMB</div>
              <div className="text-[10px] leading-tight" style={{ color: 'rgba(var(--sidebar-fg-rgb),0.35)' }}>Kristo Mosungi na Bato</div>
              {user && <div className="text-xs mt-0.5" style={{ color: 'rgba(var(--sidebar-fg-rgb),0.4)' }}>@{user.username}</div>}
            </div>
          </div>
        </div>

        {/* Divider */}
        <div className="mx-5 mb-3" style={{ height: '1px', background: 'rgba(var(--sidebar-fg-rgb),0.06)' }} />

        {/* Branch switcher — renders nothing at one branch, so a single-shop
            merchant never sees it (§ Phase 5). */}
        <div className="px-3 pb-3">
          <ShopSwitcher />
        </div>

        {/* Nav section label */}
        <div className="px-5 mb-2">
          <span className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'rgba(var(--sidebar-fg-rgb),0.25)' }}>
            {t.nav.navigation}
          </span>
        </div>

        {/* Nav items */}
        <nav className="relative flex-1 min-h-0 px-3 space-y-0.5 overflow-y-auto pb-3 sidebar-scroll">
          {NAV.map((node) =>
            isGroup(node) ? (
              <NavGroup key={node.id} group={node} activeHref={activeHref} />
            ) : (
              <NavLink key={node.href} item={node} active={node.href === activeHref} />
            ),
          )}
        </nav>

        {/* Bottom section */}
        <div className="relative p-3" style={{ borderTop: '1px solid rgba(var(--sidebar-fg-rgb),0.06)' }}>
          {/*
            Visit website. `/` sends a signed-in reader straight back here, so
            `?site=1` is the only way to reach the public page — which makes
            this the one link that has to be somewhere you can see. It is also
            in the user menu for mobile, where the sidebar is a closed drawer.

            A plain <a>, not next/link: the landing page's pre-paint session
            script has to run, and a client-side route transition would skip it.
          */}
          <a
            href="/?site=1"
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all duration-200"
            style={{ color: 'rgba(var(--sidebar-fg-rgb),0.5)' }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLAnchorElement).style.background = 'rgba(var(--sidebar-fg-rgb),0.06)'; (e.currentTarget as HTMLAnchorElement).style.color = 'var(--sidebar-fg)'; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLAnchorElement).style.background = 'transparent'; (e.currentTarget as HTMLAnchorElement).style.color = 'rgba(var(--sidebar-fg-rgb),0.5)'; }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4 flex-shrink-0">
              <circle cx="12" cy="12" r="9" />
              <path d="M3.2 9h17.6M3.2 15h17.6" />
              <path d="M12 3a15 15 0 010 18a15 15 0 010-18z" />
            </svg>
            <span className="flex-1 text-left truncate">{t.nav.website}</span>
          </a>

          <Button variant="plain"
            onClick={() => { logout(); router.push('/login'); }}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all duration-200"
            style={{ color: 'rgba(var(--sidebar-fg-rgb),0.5)' }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'rgba(239,68,68,0.1)'; (e.currentTarget as HTMLButtonElement).style.color = '#F87171'; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent'; (e.currentTarget as HTMLButtonElement).style.color = 'rgba(var(--sidebar-fg-rgb),0.5)'; }}
          >
            {user && <UserAvatar username={user.username} />}
            <span className="flex-1 text-left truncate">{t.nav.signOut}</span>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5 opacity-50 flex-shrink-0">
              <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>
            </svg>
          </Button>
        </div>
      </aside>

      {/* ─── Main content ─────────────────────────────────────────────────── */}
      <main
        className="flex-1 overflow-auto pt-14"
        style={{ background: 'var(--background)' }}
      >
        <RouteGuard allowed={routeAllowed || !hydrated || !user} />
        <PersonaBanner />
        <div className={!isMobile && !sidebarOpen ? 'max-w-7xl mx-auto' : ''}>
          {/* Renders nothing unless the view spans every branch, where the API
              refuses writes — without it the disabled buttons look broken
              rather than deliberate. */}
          <div className="px-4 pt-4 sm:px-6">
            <AllShopsBanner />
          </div>
          {/* Suppress the page while the redirect above is in flight, so a
              forbidden page never flashes its (failing) queries. */}
          {routeAllowed || !hydrated || !user ? children : null}
        </div>
      </main>
    </div>
    </ToastProvider>
    </ConfirmProvider>
  );
}

/**
 * React Query wraps the shell rather than sitting in the root layout, because
 * `MainShell` itself calls `useQuery` and so must be a child of the provider.
 */
export default function MainLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppProviders>
      <MainShell>{children}</MainShell>
    </AppProviders>
  );
}
