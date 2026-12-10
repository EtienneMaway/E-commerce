import { ApiProperty } from '@nestjs/swagger';
import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { ConsignmentItem } from './consignment-item.entity';
import { InventoryEntry, InventorySource } from './inventory-entry.entity';

/**
 * Exactly what one consignment line took from one of the giver's lots at give
 * time — the consignment escrow (same idea as `branch_transfer_lot_draws`).
 *
 * The goods leave the shelf when the give is made, not when the recipient
 * confirms, so nobody can sell or give the same pieces twice. A reject or
 * cancel adds `quantity` back onto `inventory_entry_id`, the lot it came from.
 */
@Entity('consignment_lot_draws')
export class ConsignmentLotDraw {
  @ApiProperty({ example: 'uuid-v4' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'item_id', type: 'uuid' })
  itemId: string;

  @ManyToOne(() => ConsignmentItem, (i) => i.draws, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'item_id' })
  item: ConsignmentItem;

  @Column({ name: 'inventory_entry_id', type: 'uuid' })
  inventoryEntryId: string;

  @ManyToOne(() => InventoryEntry, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'inventory_entry_id' })
  inventoryEntry: InventoryEntry;

  @ApiProperty({ example: 4 })
  @Column({ type: 'int' })
  quantity: number;

  @ApiProperty({ example: '42.0000' })
  @Column({ name: 'unit_cost', type: 'decimal', precision: 14, scale: 4 })
  unitCost: string;

  @ApiProperty({ enum: InventorySource })
  @Column({ type: 'enum', enum: InventorySource, enumName: 'inventory_entries_source_enum' })
  source: InventorySource;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
