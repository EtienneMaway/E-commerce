import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { User } from './user.entity';

/**
 * Money taken out of the "Mini profits" drawer — the profit minis hand over
 * with their handovers (`mini_settlements.profit_handed_fc`). Kept apart from
 * owner withdrawals and business cash. FC is the drawer's unit; a USD
 * withdrawal is converted at the System Selling Rate and keeps both.
 */
@Entity('mini_profit_withdrawals')
@Index('IDX_mini_profit_withdrawals_org_shop_date', ['orgId', 'shopId', 'createdAt'])
export class MiniProfitWithdrawal {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'org_id', type: 'uuid' })
  orgId: string;

  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @ApiProperty({ example: '50000.0000', description: 'Taken out of the drawer, FC' })
  @Column({ name: 'amount_fc', type: 'decimal', precision: 14, scale: 4 })
  amountFc: string;

  @ApiProperty({ enum: ['FC', 'USD'] })
  @Column({ type: 'varchar', length: 3, default: 'FC' })
  currency: 'FC' | 'USD';

  @ApiProperty({ example: '20.0000', description: 'The amount as typed, in `currency`' })
  @Column({ type: 'decimal', precision: 14, scale: 4 })
  amount: string;

  @ApiPropertyOptional({ example: '2700.0000', description: 'System Selling Rate used for a USD withdrawal' })
  @Column({ name: 'usd_to_fc_rate', type: 'decimal', precision: 14, scale: 4, nullable: true })
  usdToFcRate: string | null;

  @ApiPropertyOptional({ example: 'Generator fuel' })
  @Column({ type: 'varchar', length: 300, nullable: true })
  note: string | null;

  @Column({ name: 'actor_id', type: 'uuid' })
  actorId: string;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'actor_id' })
  actor: User | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
