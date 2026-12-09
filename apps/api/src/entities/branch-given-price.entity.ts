import { ApiProperty } from '@nestjs/swagger';
import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

/**
 * The last price per piece branch A gave a product to branch B at — what B owes
 * A for each piece. One row per (giving branch, receiving branch, product),
 * overwritten on every send (whether the sender changed the price or kept it),
 * so the next send to that branch defaults to it. Sized products have one price
 * for the whole product, keyed by the group name.
 *
 * USD at 4dp like every other ledger column.
 */
@Entity('branch_given_prices')
@Unique('UQ_branch_given_prices_pair_product', ['orgId', 'fromShopId', 'toShopId', 'productName'])
export class BranchGivenPrice {
  @ApiProperty({ example: 'uuid-v4' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'org_id', type: 'uuid' })
  orgId: string;

  @ApiProperty({ description: 'The giving branch' })
  @Column({ name: 'from_shop_id', type: 'uuid' })
  fromShopId: string;

  @ApiProperty({ description: 'The receiving branch' })
  @Column({ name: 'to_shop_id', type: 'uuid' })
  toShopId: string;

  @ApiProperty({ example: 'rice 50kg', description: 'Stored in lowercase' })
  @Column({ name: 'product_name', type: 'varchar' })
  productName: string;

  @ApiProperty({ example: '12.5000', description: 'USD per piece' })
  @Column({ name: 'unit_price', type: 'decimal', precision: 14, scale: 4 })
  unitPrice: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @ApiProperty({ description: 'When this price was last used' })
  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
