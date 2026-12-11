import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * "Mini profits" drawer: the profit minis hand over (after their expenses) is
 * stamped on each handover approved from now on, and withdrawn separately.
 * Handovers approved before this keep null — they are not counted.
 */
export class AddMiniProfitDrawer1000000000051 implements MigrationInterface {
  name = 'AddMiniProfitDrawer1000000000051';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "mini_settlements" ADD COLUMN IF NOT EXISTS "profit_handed_fc" decimal(14,4)`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mini_profit_withdrawals" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "org_id" uuid NOT NULL,
        "shop_id" uuid NOT NULL,
        "amount_fc" decimal(14,4) NOT NULL,
        "currency" varchar(3) NOT NULL DEFAULT 'FC',
        "amount" decimal(14,4) NOT NULL,
        "usd_to_fc_rate" decimal(14,4),
        "note" varchar(300),
        "actor_id" uuid NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_mini_profit_withdrawals" PRIMARY KEY ("id")
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_mini_profit_withdrawals_org_shop_date" ON "mini_profit_withdrawals" ("org_id", "shop_id", "created_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "mini_profit_withdrawals"`);
    await queryRunner.query(`ALTER TABLE "mini_settlements" DROP COLUMN IF EXISTS "profit_handed_fc"`);
  }
}
