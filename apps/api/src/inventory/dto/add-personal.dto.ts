import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDecimal,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
  IsPositive,
  IsString,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class AddPersonalDto {
  @ApiProperty({ example: 'Rice 50kg' })
  @IsString()
  @MinLength(2)
  productName: string;

  @ApiProperty({ example: '25.00', description: 'Cost price you paid per unit' })
  @IsDecimal({ decimal_digits: '1,4' })
  unitCost: string;

  @ApiProperty({ example: '30.00', description: 'Price you intend to sell at' })
  @IsDecimal({ decimal_digits: '1,4' })
  sellingPrice: string;

  @ApiProperty({ example: 100 })
  @IsInt()
  @IsPositive()
  quantity: number;

  @ApiPropertyOptional({ example: 'Grains' })
  @IsString()
  @IsOptional()
  category?: string;

  @ApiPropertyOptional({ example: '240.00', description: 'Purchase price for one full carton' })
  @IsDecimal({ decimal_digits: '1,4' })
  @IsOptional()
  cartonPrice?: string;

  @ApiPropertyOptional({ example: 20, description: 'How many pieces make one carton' })
  @IsInt()
  @IsPositive()
  @IsOptional()
  @Type(() => Number)
  piecesPerCarton?: number;

  @ApiPropertyOptional({ example: 20, description: 'Markup % used to price this product (remembered for restocks)' })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1000)
  @IsOptional()
  @Type(() => Number)
  markupPercent?: number;

  @ApiPropertyOptional({ example: 5, description: 'Tax % used to price this product' })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1000)
  @IsOptional()
  @Type(() => Number)
  taxPercent?: number;

  @ApiPropertyOptional({ example: 3, description: 'Transport % used to price this product' })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1000)
  @IsOptional()
  @Type(() => Number)
  transportPercent?: number;
}
