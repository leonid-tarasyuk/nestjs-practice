import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  IsUUID,
  Max,
  MaxLength,
} from 'class-validator';
import { IsOptionalNonNull } from '../../../common/validation/is-optional-non-null.decorator';

/** Keeps order totals (price x quantity x items) far below the numeric(10,2) limit. */
export const MAX_PIZZA_PRICE = 10_000;

export class CreatePizzaDto {
  /** @example "Margherita" */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  /** @example "Classic tomato sauce, mozzarella and basil" */
  @IsOptionalNonNull()
  @IsString()
  @MaxLength(2000)
  description?: string;

  /** Price with up to 2 decimals (max 10000). @example 12.5 */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  @Max(MAX_PIZZA_PRICE)
  price: number;

  /** Ids of existing ingredients. */
  @IsOptionalNonNull()
  @IsArray()
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ingredientIds?: string[];
}
