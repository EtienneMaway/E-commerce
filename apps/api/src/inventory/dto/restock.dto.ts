import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMinSize,
  IsDecimal,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/** New prices for a restock. When present they replace the old ones. */
export class RestockPriceChangeDto {
  @ApiProperty({ example: '12.5000', description: 'New buying price per piece (USD)' })
  @IsDecimal({ decimal_digits: '1,4' })
  unitCost: string;

  @ApiProperty({ example: '15.0000', description: 'New selling price per piece (USD)' })
  @IsDecimal({ decimal_digits: '1,4' })
  sellingPrice: string;

  @ApiPropertyOptional({ example: '150.0000', description: 'New buying price for one full carton (USD)' })
  @IsDecimal({ decimal_digits: '1,4' })
  @IsOptional()
  cartonPrice?: string;

  @ApiPropertyOptional({ example: 20 })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1000)
  @IsOptional()
  @Type(() => Number)
  markupPercent?: number;

  @ApiPropertyOptional({ example: 0 })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1000)
  @IsOptional()
  @Type(() => Number)
  taxPercent?: number;

  @ApiPropertyOptional({ example: 0 })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1000)
  @IsOptional()
  @Type(() => Number)
  transportPercent?: number;
}

export class RestockItemDto {
  @ApiProperty({ example: 'rice 50kg', description: 'An existing simple product' })
  @IsString()
  @MinLength(2)
  productName: string;

  @ApiProperty({ example: 40, description: 'Pieces to add' })
  @IsInt()
  @IsPositive()
  @Type(() => Number)
  quantity: number;

  @ApiPropertyOptional({
    type: RestockPriceChangeDto,
    description:
      'Omit to restock at the existing prices. When set (owner only), the new prices apply to ' +
      'this restock; the new selling price also applies to all remaining stock of the product.',
  })
  @ValidateNested()
  @Type(() => RestockPriceChangeDto)
  @IsOptional()
  priceChange?: RestockPriceChangeDto;
}

export class RestockDto {
  @ApiProperty({ type: [RestockItemDto] })
  @ValidateNested({ each: true })
  @Type(() => RestockItemDto)
  @ArrayMinSize(1)
  items: RestockItemDto[];
}
