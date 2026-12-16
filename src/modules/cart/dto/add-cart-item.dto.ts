import { IsInt, IsUUID, Max, Min } from 'class-validator';

export const MAX_ITEM_QUANTITY = 99;

export class AddCartItemDto {
  @IsUUID()
  pizzaId: string;

  /** @example 2 */
  @IsInt()
  @Min(1)
  @Max(MAX_ITEM_QUANTITY)
  quantity: number;
}
