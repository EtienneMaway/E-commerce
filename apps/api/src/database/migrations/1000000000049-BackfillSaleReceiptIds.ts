import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Every sale belongs to a receipt. Sales already sharing a receipt number keep
 * it (that is how they were printed); a sale recorded before receipt numbers
 * existed gets its own, in the "XXXX-XXXX" shape. Plus an index for opening a
 * receipt and listing receipts.
 */
export class BackfillSaleReceiptIds1000000000049 implements MigrationInterface {
  name = 'BackfillSaleReceiptIds1000000000049';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sale_transactions"
      SET "receipt_id" = UPPER(SUBSTR(h, 1, 4) || '-' || SUBSTR(h, 5, 4))
      FROM (
        SELECT "id" AS sid, MD5("id"::text || clock_timestamp()::text || random()::text) AS h
        FROM "sale_transactions" WHERE "receipt_id" IS NULL
      ) gen
      WHERE "sale_transactions"."id" = gen.sid`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_sale_transactions_org_receipt" ON "sale_transactions" ("org_id", "receipt_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The numbers stay: they may already be printed on receipts.
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_sale_transactions_org_receipt"`);
  }
}
