import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { User } from './user.entity';
import { Payment } from './payment.entity';
import { MiniSettlementItem } from './mini-settlement-item.entity';
import { MiniExpense } from './mini-expense.entity';
import { MiniTeamMember } from './mini-team-member.entity';

/**
 * One product line sold during the cycle this handover settles — snapshotted at
 * create time so the mini's printable handover receipt itemizes the sales that
 * make up the cash, immutably, long after the fact. Display-only (all money in
 * FC as strings); the ledger math still runs off the aggregate `cashAmount`.
 */
export interface MiniSettlementSoldLine {
  productName: string;
  variantLabel: string | null;
  qtySold: number;
  piecesPerCarton: number | null;
  /** FC owed to the owner for these units (agreed price × qty) — the cash contribution. */
  agreedValueFc: string;
  /** The mini's markup on these units, FC. */
  profitFc: string;
}

/**
 * One sale the mini rejected as a mistake during the cycle this handover
 * settles — snapshotted at create time so the printed handover report shows
 * what was voided, next to what was sold. The pieces went back on the shelf, so
 * they are already counted in the returns; this section exists so the employer
 * can see the correction happened rather than wondering why a receipt they were
 * shown is missing from the sold list.
 */
export interface MiniSettlementRejectedLine {
  productName: string;
  variantLabel: string | null;
  qtySold: number;
  /** FC value the rejected sale would have owed the owner, at its locked rate. */
  agreedValueFc: string;
  /** ISO timestamp of the rejection. */
  rejectedAt: string;
  reason: string | null;
}

export enum MiniSettlementStatus {
  /** Mini employee handed over cash + returns on the app; awaiting owner approval. */
  PENDING = 'PENDING',
  /** Owner/full employee acknowledged the handover — cash booked, returns re-stocked. */
  APPROVED = 'APPROVED',
  /** Owner/full employee rejected the handover — no side effects. */
  REJECTED = 'REJECTED',
}

/**
 * A mini-employee handover ("here's what I sold, here's what remained"): an
 * aggregate cash amount for goods sold (at the owner-set agreed price) plus a
 * list of unsold items being returned. Created by the mini on the app, approved
 * by the owner or a full employee on the dashboard. On approval the cash books
 * as a single DEBTOR_TO_OWNER payment (differentiated from direct daily sales)
 * and the returns re-enter the owner's sellable stock.
 */
@Entity('mini_settlements')
export class MiniSettlement {
  @ApiProperty({ example: 'uuid-v4' })
  @PrimaryGeneratedColumn('uuid')
  id: string;


  /**
   * Tenancy: the business and the branch these books belong to
   * (MULTI_SHOP_PLAN.md §3.2). NOT NULL since migration 034.
   */
  @Column({ name: 'org_id', type: 'uuid' })
  orgId: string;

  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;


  /** Mini employee (debtor) handing over. */
  @Column({ name: 'mini_id', type: 'uuid' })
  miniId: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'mini_id' })
  mini: User;

  @ApiProperty({ enum: MiniSettlementStatus, default: MiniSettlementStatus.PENDING })
  @Column({ type: 'enum', enum: MiniSettlementStatus, default: MiniSettlementStatus.PENDING })
  status: MiniSettlementStatus;

  @ApiProperty({ example: '150.0000', description: 'Cash handed over for sold goods (at agreed price)' })
  @Column({ name: 'cash_amount', type: 'decimal', precision: 14, scale: 4, default: '0.0000' })
  cashAmount: string;

  @ApiPropertyOptional({
    example: '405000.0000',
    description:
      "FC value of the sold cash at the batches' locked rates (Σ per sale at its lot's rate). Lets the owner see a locked-rate Net pay (sold − expenses); null for pre-snapshot handovers.",
  })
  @Column({ name: 'cash_amount_fc', type: 'decimal', precision: 14, scale: 4, nullable: true })
  cashAmountFc: string | null;

  @ApiPropertyOptional({
    example: '54000.0000',
    description:
      "The mini's profit handed over with this handover (profit − their expenses, FC), stamped at approval. " +
      'It goes into the "Mini profits" drawer, not business cash. Null on handovers approved before the drawer existed.',
  })
  @Column({ name: 'profit_handed_fc', type: 'decimal', precision: 14, scale: 4, nullable: true })
  profitHandedFc: string | null;

  @ApiPropertyOptional({
    description:
      'Snapshot of the products sold in this handover cycle, for the printable receipt. Null on pre-snapshot handovers.',
  })
  @Column({ name: 'sold_lines', type: 'jsonb', nullable: true })
  soldLines: MiniSettlementSoldLine[] | null;

  @ApiPropertyOptional({
    description:
      'Snapshot of the sales rejected as mistakes during this handover cycle. Null when none were rejected (and on handovers predating the field).',
  })
  @Column({ name: 'rejected_lines', type: 'jsonb', nullable: true })
  rejectedLines: MiniSettlementRejectedLine[] | null;

  @ApiPropertyOptional({
    example: '2.00',
    description:
      'The expense ceiling percentage in force when this handover was submitted, sealed so a later change to the employment never rewrites what this handover was governed by. Null on handovers predating the field.',
  })
  @Column({ name: 'expense_allowance_pct', type: 'decimal', precision: 5, scale: 2, nullable: true })
  expenseAllowancePct: string | null;

  @ApiProperty({
    enum: ['SOLD', 'PROFIT'],
    description:
      "What the sealed percentage was a share of. PROFIT (current rule): expenses came out of the mini's own markup, " +
      'the full agreed value was handed over and nothing booked as the employer\'s expense. SOLD (handovers before ' +
      "2026-12-10): expenses were a share of sales, netted off the cash and booked as the employer's expenses.",
  })
  @Column({ name: 'expense_allowance_basis', type: 'varchar', length: 8, default: 'SOLD' })
  expenseAllowanceBasis: 'SOLD' | 'PROFIT';

  @ApiPropertyOptional({
    example: '10.00',
    description:
      "The employer's commission percentage in force when this handover was APPROVED, sealed so a later change to the employment never rewrites what this handover earns the mini. Null when no commission was set at approval time (the handover earns nothing).",
  })
  @Column({ name: 'commission_pct', type: 'decimal', precision: 5, scale: 2, nullable: true })
  commissionPct: string | null;

  @ApiPropertyOptional()
  @Column({ type: 'varchar', nullable: true })
  note: string | null;

  @ApiPropertyOptional({ description: 'The DEBTOR_TO_OWNER payment created when the cash was booked on approval' })
  @Column({ name: 'payment_id', type: 'uuid', nullable: true })
  paymentId: string | null;

  @ManyToOne(() => Payment, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'payment_id' })
  payment: Payment | null;

  @ApiPropertyOptional({ description: 'Full employee who approved/rejected on the owner\'s behalf' })
  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'actor_id' })
  actor: User | null;

  @OneToMany(() => MiniSettlementItem, (item) => item.miniSettlement, { cascade: true })
  items: MiniSettlementItem[];

  /** Expenses the mini claimed on this handover (deducted from the cash and
   *  booked as the owner's expenses on approval). */
  @OneToMany(() => MiniExpense, (e) => e.settlement)
  expenses: MiniExpense[];

  /**
   * Who was out selling with the mini during the cycle this handover closes.
   * Materialised on approval from the team attached to the cycle's
   * consignments, and editable by the owner on the dashboard from then on.
   * Record-only — no money or stock is attached to these people.
   */
  @OneToMany(() => MiniTeamMember, (m) => m.settlement)
  team: MiniTeamMember[];

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  /**
   * Every state change, not just approval. `approvedAt` stays null on reject,
   * so this is the only timestamp that moves for a rejection — which is what
   * `GET /sync/signal` derives the handovers channel from.
   */
  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;

  @ApiPropertyOptional()
  @Column({ name: 'approved_at', type: 'timestamp', nullable: true })
  approvedAt: Date | null;
}
