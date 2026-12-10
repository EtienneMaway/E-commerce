import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Consignment escrow: goods leave the giver's shelf when a consignment is made,
 * not when the recipient confirms, so the same pieces can't be sold or given
 * twice while a give is pending. Reject/cancel puts them back on the exact lot.
 *
 * - `consignment_lot_draws`: what each line took from which lot (like
 *   `branch_transfer_lot_draws`).
 * - `consignment_requests.stock_held`: true for gives made with escrow. Every
 *   existing row stays false, so PENDING gives from before this migration keep
 *   the old path (deducted at confirm) — nothing is retro-deducted.
 * - `CONSIGN_ESCROW_RETURN_IN` stock-movement reason for the return leg.
 *
 * Idempotent.
 */
export class AddConsignmentEscrow1000000000046 implements MigrationInterface {
  name = 'AddConsignmentEscrow1000000000046';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const q = (sql: string): Promise<unknown> => queryRunner.query(sql);
    // Safe inside the migration transaction on PostgreSQL 12+ (value used only later).
    await q(`ALTER TYPE "stock_movements_reason_enum" ADD VALUE IF NOT EXISTS 'CONSIGN_ESCROW_RETURN_IN'`);
    await q(`ALTER TABLE "consignment_requests" ADD COLUMN IF NOT EXISTS "stock_held" boolean NOT NULL DEFAULT false`);
    await q(`
      CREATE TABLE IF NOT EXISTS "consignment_lot_draws" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "item_id" uuid NOT NULL,
        "inventory_entry_id" uuid NOT NULL,
        "quantity" integer NOT NULL,
        "unit_cost" numeric(14,4) NOT NULL,
        "source" "inventory_entries_source_enum" NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_consignment_lot_draws" PRIMARY KEY ("id")
      )
    `);
    await q(`
      DO $$ BEGIN
        ALTER TABLE "consignment_lot_draws" ADD CONSTRAINT "FK_consignment_lot_draws_item"
          FOREIGN KEY ("item_id") REFERENCES "consignment_items"("id") ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object THEN null; END $$
    `);
    await q(`
      DO $$ BEGIN
        ALTER TABLE "consignment_lot_draws" ADD CONSTRAINT "FK_consignment_lot_draws_entry"
          FOREIGN KEY ("inventory_entry_id") REFERENCES "inventory_entries"("id") ON DELETE RESTRICT;
      EXCEPTION WHEN duplicate_object THEN null; END $$
    `);
    await q(`CREATE INDEX IF NOT EXISTS "idx_consignment_lot_draws_item" ON "consignment_lot_draws" ("item_id")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "consignment_lot_draws"`);
    await queryRunner.query(`ALTER TABLE "consignment_requests" DROP COLUMN IF EXISTS "stock_held"`);
    // Enum values can't be dropped in PostgreSQL; the unused value is harmless.
  }
}
