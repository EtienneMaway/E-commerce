import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Remember the markup / tax / transport percentages used to price a lot, so a
 * restock can reuse the same breakdown instead of re-typing it.
 *
 * Three nullable columns, no default data — existing lots stay null and the
 * apps derive an overall markup from cost vs selling price for them.
 * Re-runnable (`ADD COLUMN IF NOT EXISTS`).
 */
export class AddPricingPercentsToInventory1000000000044 implements MigrationInterface {
  name = 'AddPricingPercentsToInventory1000000000044';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "inventory_entries"
        ADD COLUMN IF NOT EXISTS "markup_percent" numeric(8,4) DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS "tax_percent" numeric(8,4) DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS "transport_percent" numeric(8,4) DEFAULT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "inventory_entries"
        DROP COLUMN IF EXISTS "transport_percent",
        DROP COLUMN IF EXISTS "tax_percent",
        DROP COLUMN IF EXISTS "markup_percent"
    `);
  }
}
