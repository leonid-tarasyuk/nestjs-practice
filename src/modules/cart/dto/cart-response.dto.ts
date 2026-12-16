import { ApiProperty } from '@nestjs/swagger';
import { CartItem } from '../entities/cart-item.entity';

export class CartResponseDto {
  @ApiProperty({ type: [CartItem] }) items: CartItem[];
  @ApiProperty({ example: 3, description: 'Total number of pizzas' }) totalQuantity: number;
  @ApiProperty({ example: 37.5, description: 'Sum of price * quantity' }) totalPrice: number;
}
