import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Given prices for branch transfers: the price per piece the receiving branch
 * owes, remembered per (giving branch, receiving branch, product) so the next
 * send defaults to it.
 *
 * - `branch_given_prices`: the remembered last price.
 * - `branch_transfer_items.given_price`: the price a line was sent at. Null on
 *   older transfers, which were valued at `unit_cost` (cost) — readers fall
 *   back to it, so existing balances and history are unchanged.
 *
 * Both shop links are composite with org_id, like branch_balances: a price can
 * only ever join two branches of its own business.
 *
 * Re-runnable (`IF NOT EXISTS`).
 */
export class AddBranchGivenPrices1000000000045 implements MigrationInterface {
  name = 'AddBranchGivenPrices1000000000045';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "branch_given_prices" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "org_id" uuid NOT NULL,
        "from_shop_id" uuid NOT NULL,
        "to_shop_id" uuid NOT NULL,
        "product_name" character varying NOT NULL,
        "unit_price" numeric(14,4) NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_branch_given_prices" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_branch_given_prices_pair_product"
          UNIQUE ("org_id", "from_shop_id", "to_shop_id", "product_name")
      )
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "branch_given_prices" ADD CONSTRAINT "FK_branch_given_prices_from_shop_org"
          FOREIGN KEY ("from_shop_id", "org_id") REFERENCES "shops" ("id", "org_id");
      EXCEPTION WHEN duplicate_object THEN NULL; END $$
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "branch_given_prices" ADD CONSTRAINT "FK_branch_given_prices_to_shop_org"
          FOREIGN KEY ("to_shop_id", "org_id") REFERENCES "shops" ("id", "org_id");
      EXCEPTION WHEN duplicate_object THEN NULL; END $$
    `);
    await queryRunner.query(`
      ALTER TABLE "branch_transfer_items"
        ADD COLUMN IF NOT EXISTS "given_price" numeric(14,4) DEFAULT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "branch_transfer_items" DROP COLUMN IF EXISTS "given_price"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "branch_given_prices"`);
  }
}
