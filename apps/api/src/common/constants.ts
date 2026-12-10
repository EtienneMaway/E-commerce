export const LOW_STOCK_THRESHOLD = 5;
export const OVERDUE_DAYS = 30;
export const BCRYPT_SALT_ROUNDS = 12;
export const JWT_EXPIRES_IN = '30d';

export const ACCOUNT_DELETION_GRACE_DAYS = 7;
export const ACCOUNT_DELETION_GRACE_MS =
  ACCOUNT_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000;
export const ACCOUNT_PURGE_SWEEP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
export const TOMBSTONE_NAME = 'Deleted user';

/**
 * `code` on every "this expense is over a spending limit" refusal (profit in the
 * till, a full employee's daily allowance, a mini's round allowance). Clients
 * match the code, never the translated message, to show the limit popup.
 */
export const EXPENSE_OVER_LIMIT = 'EXPENSE_OVER_LIMIT';

/**
 * Default expense allowance for a new MINI employee: the share of their PROFIT
 * (sale price − the price agreed with the employer) they may spend on expenses
 * per handover cycle. Adjustable per mini. Full employees keep the entity
 * default (2% of what they sell per day).
 */
export const MINI_EXPENSE_ALLOWANCE_PCT_DEFAULT = '30.00';
