import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDecimal, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class WithdrawMiniProfitDto {
  @ApiProperty({ enum: ['FC', 'USD'], example: 'FC' })
  @IsIn(['FC', 'USD'])
  currency: 'FC' | 'USD';

  @ApiProperty({ example: '50000', description: 'In `currency`; USD converts at the System Selling Rate' })
  @IsDecimal({ decimal_digits: '0,4' })
  amount: string;

  @ApiPropertyOptional({ example: 'Generator fuel' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}
