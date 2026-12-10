import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Mini expenses come out of the mini's PROFIT (sale price − agreed price),
 * not out of the value of the employer's goods.
 *
 * - `mini_settlements.expense_allowance_basis`: what the sealed percentage was
 *   a share of. Every existing handover is 'SOLD' (the old rule: expenses
 *   netted the cash and booked as the employer's expenses); new handovers are
 *   written as 'PROFIT' by the API, so history keeps reading correctly.
 *
 * Existing employments keep their percentage (the employer adjusts it); new
 * minis get 30% from the API. Idempotent.
 */
export class MiniExpensesFromProfit1000000000047 implements MigrationInterface {
  name = 'MiniExpensesFromProfit1000000000047';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "mini_settlements" ADD COLUMN IF NOT EXISTS "expense_allowance_basis" varchar(8) NOT NULL DEFAULT 'SOLD'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "mini_settlements" DROP COLUMN IF EXISTS "expense_allowance_basis"`);
  }
}
