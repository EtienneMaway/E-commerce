import { MigrationInterface, QueryRunner } from 'typeorm';

/** Last selling price each recipient set on given goods (see the entity). */
export class AddRememberedSellingPrices1000000000048 implements MigrationInterface {
  name = 'AddRememberedSellingPrices1000000000048';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "remembered_selling_prices" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "holder_id" uuid NOT NULL,
        "product_name" varchar NOT NULL,
        "price_key" varchar(48) NOT NULL DEFAULT '',
        "unit_price" decimal(14,4) NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_remembered_selling_prices" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_remembered_selling_prices_holder_key" UNIQUE ("holder_id", "product_name", "price_key")
      )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "remembered_selling_prices"`);
  }
}
