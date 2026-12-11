import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Mini profits drawer from day one: every approved handover gets the profit
 * the mini made in its cycle, minus their expenses where those came out of
 * their profit (PROFIT basis; under the older SOLD basis the business paid the
 * expenses, so nothing is deducted). Never below 0. Only fills handovers that
 * have no figure yet, so it is safe to run more than once.
 *
 * The cycle's profit: the handover's sold-lines snapshot when it has one,
 * else the mini's live sales between the previous approved handover and this
 * one, at each sale's locked rate (or the business's rate when none).
 */
export class BackfillMiniProfitHanded1000000000052 implements MigrationInterface {
  name = 'BackfillMiniProfitHanded1000000000052';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      WITH ordered AS (
        SELECT ms.id, ms.mini_id, ms.org_id, ms.approved_at, ms.sold_lines, ms.expense_allowance_basis,
               LAG(ms.approved_at) OVER (PARTITION BY ms.mini_id, ms.org_id ORDER BY ms.approved_at) AS prev_at
        FROM "mini_settlements" ms
        WHERE ms.status = 'APPROVED' AND ms.approved_at IS NOT NULL
      ),
      calc AS (
        SELECT o.id,
          CASE
            WHEN o.sold_lines IS NOT NULL AND jsonb_typeof(o.sold_lines) = 'array' THEN (
              SELECT COALESCE(SUM(NULLIF(e->>'profitFc', '')::numeric), 0)
              FROM jsonb_array_elements(o.sold_lines) e
            )
            ELSE (
              SELECT COALESCE(SUM(s.profit * COALESCE(
                s.usd_to_fc_rate_snapshot,
                (SELECT er.usd_to_fc_rate FROM "exchange_rates" er WHERE er.org_id = o.org_id ORDER BY er.updated_at DESC LIMIT 1),
                0
              )), 0)
              FROM "sale_transactions" s
              WHERE s.owner_id = o.mini_id
                AND s.org_id = o.org_id
                AND s.rejected_at IS NULL
                AND (o.prev_at IS NULL OR s.created_at > o.prev_at)
                AND s.created_at <= o.approved_at
            )
          END AS profit,
          CASE
            WHEN o.expense_allowance_basis = 'PROFIT' THEN (
              SELECT COALESCE(SUM(me.amount), 0) FROM "mini_expenses" me WHERE me.settlement_id = o.id
            )
            ELSE 0
          END AS spent
        FROM ordered o
      )
      UPDATE "mini_settlements" ms
      SET "profit_handed_fc" = GREATEST(c.profit - c.spent, 0)
      FROM calc c
      WHERE ms.id = c.id AND ms."profit_handed_fc" IS NULL`);
  }

  public async down(): Promise<void> {
    // The figures stay — withdrawals may already be counted against them.
  }
}
