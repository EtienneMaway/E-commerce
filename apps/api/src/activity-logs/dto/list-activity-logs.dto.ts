import { IsArray, IsDateString, IsEnum, IsInt, IsOptional, IsPositive, Max } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsUuidOrSelf } from '../../common/actor-filter';

export enum ActivityLogType {
  SALE = 'SALE',
  /** A receipt, or one line of it, rejected as a mistake (stock returned). */
  SALE_REJECTED = 'SALE_REJECTED',
  CONSIGNMENT = 'CONSIGNMENT',
  EXTERNAL_PRODUCT_OUT = 'EXTERNAL_PRODUCT_OUT',
  EXTERNAL_PAYMENT_IN = 'EXTERNAL_PAYMENT_IN',
  EXTERNAL_PRODUCT_IN = 'EXTERNAL_PRODUCT_IN',
  EXTERNAL_PAYMENT_OUT = 'EXTERNAL_PAYMENT_OUT',
  PAYMENT_TO_SUPPLIER = 'PAYMENT_TO_SUPPLIER',
  PAYMENT_FROM_DEBTOR = 'PAYMENT_FROM_DEBTOR',
  /**
   * A mini employee's approved handover. Not a separate table read: an approved
   * handover books its cash as a DEBTOR_TO_OWNER payment, so this is that same
   * payment recognised and relabelled rather than a second entry for the same
   * money. See ActivityLogsService.loadPayments.
   */
  HANDOVER = 'HANDOVER',
  EXPENSE = 'EXPENSE',
  INVENTORY_PERSONAL_ADDED = 'INVENTORY_PERSONAL_ADDED',
  INVENTORY_RECEIVED_FROM_SUPPLIER = 'INVENTORY_RECEIVED_FROM_SUPPLIER',
  /** Money taken out of the "Mini profits" drawer. */
  MINI_PROFIT_WITHDRAWAL = 'MINI_PROFIT_WITHDRAWAL',
}

export const ALL_ACTIVITY_LOG_TYPES: ActivityLogType[] = Object.values(ActivityLogType);

export class ListActivityLogsDto {
  @ApiPropertyOptional({
    isArray: true,
    enum: ActivityLogType,
    description: 'Restrict to one or more action types. Repeat the param or pass a comma-separated value.',
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') return value.split(',').map((s) => s.trim()).filter(Boolean);
    return value;
  })
  @IsArray()
  @IsEnum(ActivityLogType, { each: true })
  actionTypes?: ActivityLogType[];

  @ApiPropertyOptional({ description: "Filter by actor. UUID = one employee; 'self' = the current viewer's own rows; omit for all actors including the owner." })
  @IsOptional()
  @IsUuidOrSelf()
  actorId?: string;

  @ApiPropertyOptional({ example: '2026-04-01' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ example: '2026-04-30' })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  page?: number = 1;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  // Hard ceiling: without it `?limit=100000` defeats pagination entirely.
  @Max(200)
  limit?: number = 10;
}
