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
 * The last selling price a person set on goods they RECEIVED as a give
 * (CONSIGNED_IN: a mini employee, or a merchant given goods on credit). The
 * next give of the same product lands at this price instead of the agreed one;
 * every edit replaces it. Stock a branch owns remembers in `product_prices` /
 * the size's selling price instead.
 *
 * `priceKey` says which price: '' = a simple product's piece price,
 * 'v:<variantId>' = one size's piece price, 'g:<groupId>' = a sized product's
 * whole-carton price. Ids are the GIVER's (they travel on every give).
 */
@Entity('remembered_selling_prices')
@Unique('UQ_remembered_selling_prices_holder_key', ['holderId', 'productName', 'priceKey'])
export class RememberedSellingPrice {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** The person whose books the goods sit on (the recipient of the give). */
  @Column({ name: 'holder_id', type: 'uuid' })
  holderId: string;

  @ApiProperty({ example: 'rice 50kg', description: 'Stored in lowercase' })
  @Column({ name: 'product_name', type: 'varchar' })
  productName: string;

  @Column({ name: 'price_key', type: 'varchar', length: 48, default: '' })
  priceKey: string;

  @ApiProperty({ example: '30.0000' })
  @Column({ name: 'unit_price', type: 'decimal', precision: 14, scale: 4 })
  unitPrice: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
