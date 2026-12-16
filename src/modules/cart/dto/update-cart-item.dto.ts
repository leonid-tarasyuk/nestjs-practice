import { IsInt, Max, Min } from 'class-validator';
import { MAX_ITEM_QUANTITY } from './add-cart-item.dto';

export class UpdateCartItemDto {
  /** New quantity (1-99). @example 3 */
  @IsInt()
  @Min(1)
  @Max(MAX_ITEM_QUANTITY)
  quantity: number;
}
