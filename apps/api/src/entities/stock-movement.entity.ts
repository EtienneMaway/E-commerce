import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { InventoryEntry } from './inventory-entry.entity';
import { User } from './user.entity';

export enum StockMovementReason {
  // Positive (qty in)
  PURCHASE = 'PURCHASE',
  RECEIVE_SUPPLIER = 'RECEIVE_SUPPLIER',
  CUSTOMER_RETURN = 'CUSTOMER_RETURN',
  RECOUNT_UP = 'RECOUNT_UP',
  OTHER_IN = 'OTHER_IN',
  EXTERNAL_IN = 'EXTERNAL_IN',
  /** Owner receives unsold goods back from a mini-employee handover (re-stocked). */
  CONSIGN_RETURN_IN = 'CONSIGN_RETURN_IN',
  /** A sale was rejected as a mistake — its quantity goes back on the shelf. */
  SALE_REJECTED = 'SALE_REJECTED',
  /** A lot arrives in a full employee's custody (the receiving leg of an issue). */
  CUSTODY_IN = 'CUSTODY_IN',
  /** Unsold goods come back off a custodian's volume onto the unassigned shelf. */
  CUSTODY_RETURN_IN = 'CUSTODY_RETURN_IN',
  /** A lot arrives at the receiving branch of a branch transfer. */
  TRANSFER_IN = 'TRANSFER_IN',
  /** A rejected or cancelled branch transfer puts the goods back on the lot they left. */
  TRANSFER_RETURN_IN = 'TRANSFER_RETURN_IN',
  /** A rejected or cancelled consignment puts the escrowed goods back on the lot they left. */
  CONSIGN_ESCROW_RETURN_IN = 'CONSIGN_ESCROW_RETURN_IN',
  // Negative (qty out)
  SALE = 'SALE',
  CONSIGN_OUT = 'CONSIGN_OUT',
  /** Mini-employee returns unsold consigned goods to the owner (leaves their books). */
  CONSIGN_RETURN_OUT = 'CONSIGN_RETURN_OUT',
  /** A lot leaves the unassigned shelf into a full employee's custody. */
  CUSTODY_OUT = 'CUSTODY_OUT',
  /** Goods leave a custodian's volume at handover (the giving leg of a return). */
  CUSTODY_RETURN_OUT = 'CUSTODY_RETURN_OUT',
  /** Goods leave the sending branch into the escrow of a branch transfer. */
  TRANSFER_OUT = 'TRANSFER_OUT',
  EXTERNAL_OUT = 'EXTERNAL_OUT',
  DAMAGE = 'DAMAGE',
  LOSS = 'LOSS',
  THEFT = 'THEFT',
  EXPIRY = 'EXPIRY',
  SUPPLIER_RETURN = 'SUPPLIER_RETURN',
  INTERNAL_USE = 'INTERNAL_USE',
  RECOUNT_DOWN = 'RECOUNT_DOWN',
  OTHER_OUT = 'OTHER_OUT',
}

/**
 * Subset of StockMovementReason that users can pick manually via
 * POST /inventory/:id/adjust. Auto-only reasons (PURCHASE, RECEIVE_SUPPLIER,
 * SALE, CONSIGN_OUT) are excluded so the API is impossible to misuse.
 */
export enum ManualStockMovementReason {
  CUSTOMER_RETURN = 'CUSTOMER_RETURN',
  RECOUNT_UP = 'RECOUNT_UP',
  OTHER_IN = 'OTHER_IN',
  DAMAGE = 'DAMAGE',
  LOSS = 'LOSS',
  THEFT = 'THEFT',
  EXPIRY = 'EXPIRY',
  SUPPLIER_RETURN = 'SUPPLIER_RETURN',
  INTERNAL_USE = 'INTERNAL_USE',
  RECOUNT_DOWN = 'RECOUNT_DOWN',
  OTHER_OUT = 'OTHER_OUT',
}

export const POSITIVE_REASONS: ReadonlySet<StockMovementReason> = new Set([
  StockMovementReason.PURCHASE,
  StockMovementReason.RECEIVE_SUPPLIER,
  StockMovementReason.CUSTOMER_RETURN,
  StockMovementReason.RECOUNT_UP,
  StockMovementReason.OTHER_IN,
  StockMovementReason.EXTERNAL_IN,
  StockMovementReason.CONSIGN_RETURN_IN,
  StockMovementReason.SALE_REJECTED,
  StockMovementReason.CUSTODY_IN,
  StockMovementReason.CUSTODY_RETURN_IN,
  StockMovementReason.TRANSFER_IN,
  StockMovementReason.TRANSFER_RETURN_IN,
  StockMovementReason.CONSIGN_ESCROW_RETURN_IN,
]);

export const NOTES_REQUIRED_REASONS: ReadonlySet<StockMovementReason> = new Set([
  StockMovementReason.RECOUNT_UP,
  StockMovementReason.RECOUNT_DOWN,
  StockMovementReason.OTHER_IN,
  StockMovementReason.OTHER_OUT,
]);

@Entity('stock_movements')
@Index('idx_stock_movements_owner_created', ['ownerId', 'createdAt'])
@Index('idx_stock_movements_entry_created', ['inventoryEntryId', 'createdAt'])
@Index('idx_stock_movements_reason', ['reason'])
export class StockMovement {
  @ApiProperty({ example: 'uuid-v4' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'inventory_entry_id', type: 'uuid' })
  inventoryEntryId: string;

  @ManyToOne(() => InventoryEntry, (entry) => entry.movements, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'inventory_entry_id' })
  inventoryEntry: InventoryEntry;

  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId: string;

  /**
   * Tenancy: the business and the branch these books belong to
   * (MULTI_SHOP_PLAN.md §3.2). NOT NULL since migration 034.
   */
  @Column({ name: 'org_id', type: 'uuid' })
  orgId: string;

  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'owner_id' })
  owner: User;

  @ApiProperty({ enum: StockMovementReason })
  @Column({ type: 'enum', enum: StockMovementReason })
  reason: StockMovementReason;

  @ApiProperty({ example: -5, description: 'Signed delta. Positive = stock added, negative = stock removed.' })
  @Column({ name: 'qty_delta', type: 'int' })
  qtyDelta: number;

  @ApiProperty({ example: 50 })
  @Column({ name: 'qty_before', type: 'int' })
  qtyBefore: number;

  @ApiProperty({ example: 45 })
  @Column({ name: 'qty_after', type: 'int' })
  qtyAfter: number;

  @ApiProperty({ example: '25.00', description: 'Unit cost at the time of the movement (snapshot)' })
  @Column({ name: 'unit_cost_snapshot', type: 'decimal', precision: 14, scale: 4 })
  unitCostSnapshot: string;

  @ApiPropertyOptional()
  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @ApiPropertyOptional()
  @Column({ name: 'sale_transaction_id', type: 'uuid', nullable: true })
  saleTransactionId: string | null;

  @ApiPropertyOptional()
  @Column({ name: 'consignment_request_id', type: 'uuid', nullable: true })
  consignmentRequestId: string | null;

  @ApiPropertyOptional()
  @Column({ name: 'supplier_debt_id', type: 'uuid', nullable: true })
  supplierDebtId: string | null;

  @ApiProperty()
  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
