import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { SalesFilterDto } from './sales-filter.dto';

/** The sales list, one row per receipt. Same filters as the per-sale list. */
export class ReceiptsFilterDto extends SalesFilterDto {
  @ApiPropertyOptional({
    description: 'Search: any receipt with a matching product, client name or phone, or receipt number.',
    example: 'mukendi',
  })
  @IsString()
  @MaxLength(100)
  @IsOptional()
  q?: string;
}

export class ReceiptPersonDto {
  @ApiProperty() id: string;
  @ApiProperty() username: string;
}

export class ReceiptSummary {
  @ApiProperty({ example: 'R7K2-9QXA' }) receiptId: string;
  @ApiProperty({ description: 'Branch of the receipt' }) shopId: string;
  @ApiProperty({ example: 'oil, rice', description: 'What was bought, for the list and search' }) products: string;
  @ApiProperty() date: string;
  @ApiPropertyOptional({ nullable: true }) clientName: string | null;
  @ApiPropertyOptional({ nullable: true }) clientPhone: string | null;
  @ApiPropertyOptional({ type: ReceiptPersonDto, nullable: true }) actor: ReceiptPersonDto | null;
  @ApiProperty({ description: 'Sale lines on this receipt (in the listed status)' }) lines: number;
  @ApiProperty() pieces: number;
  @ApiProperty({ example: '45.0000', description: 'Total paid (USD)' }) total: string;
  @ApiProperty({ example: '9.0000', description: 'Total profit (USD)' }) profit: string;
  @ApiProperty({ description: 'Lines of this receipt voided as mistakes' }) voidedLines: number;
  @ApiPropertyOptional({ nullable: true }) rejectedAt: string | null;
  @ApiPropertyOptional({ nullable: true }) rejectionReason: string | null;
  @ApiPropertyOptional({ type: ReceiptPersonDto, nullable: true }) rejectedBy: ReceiptPersonDto | null;
}

export class ReceiptsTotals {
  @ApiProperty() revenue: string;
  @ApiProperty() profit: string;
}

export class ReceiptsPage {
  @ApiProperty({ type: [ReceiptSummary] }) data: ReceiptSummary[];
  @ApiProperty({ description: 'Receipts matching the filter' }) total: number;
  @ApiPropertyOptional({ type: ReceiptsTotals, description: 'Whole-filter totals, page 1 only' })
  totals?: ReceiptsTotals;
}

/** A grouped row as Postgres returns it. */
export interface RawReceipt {
  receiptId: string;
  shopId: string;
  products: string | null;
  date: string;
  clientName: string | null;
  clientPhone: string | null;
  actorId: string | null;
  lines: string;
  pieces: string;
  total: string;
  profit: string;
  voidedLines: string;
  rejectedAt: string | null;
  rejectionReason: string | null;
  rejectedById: string | null;
}
