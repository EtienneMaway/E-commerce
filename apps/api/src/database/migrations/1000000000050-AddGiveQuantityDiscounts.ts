import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The owner's quantity discount on goods given away. A give already keeps the
 * price before a discount (`original_unit_price`); this records the % so the
 * "last price given" stays the undiscounted one. A branch send gets both.
 */
export class AddGiveQuantityDiscounts1000000000050 implements MigrationInterface {
  name = 'AddGiveQuantityDiscounts1000000000050';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "consignment_items" ADD COLUMN IF NOT EXISTS "quantity_discount_pct" decimal(5,2)`,
    );
    await queryRunner.query(
      `ALTER TABLE "branch_transfer_items" ADD COLUMN IF NOT EXISTS "original_given_price" decimal(14,4)`,
    );
    await queryRunner.query(
      `ALTER TABLE "branch_transfer_items" ADD COLUMN IF NOT EXISTS "quantity_discount_pct" decimal(5,2)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "branch_transfer_items" DROP COLUMN IF EXISTS "quantity_discount_pct"`);
    await queryRunner.query(`ALTER TABLE "branch_transfer_items" DROP COLUMN IF EXISTS "original_given_price"`);
    await queryRunner.query(`ALTER TABLE "consignment_items" DROP COLUMN IF EXISTS "quantity_discount_pct"`);
  }
}
