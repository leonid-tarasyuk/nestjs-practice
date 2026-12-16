import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiAuth } from '../../common/decorators/api-auth.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ErrorResponseDto } from '../../common/filters/error-response.dto';
import { CartService } from './cart.service';
import { AddCartItemDto } from './dto/add-cart-item.dto';
import { CartResponseDto } from './dto/cart-response.dto';
import { UpdateCartItemDto } from './dto/update-cart-item.dto';

@ApiTags('Cart')
@ApiAuth()
@ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'Missing or invalid token' })
@Controller('cart')
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  @ApiOperation({ summary: 'View own cart' })
  @ApiOkResponse({ type: CartResponseDto })
  getCart(@CurrentUser('id') userId: string) {
    return this.cartService.getCart(userId);
  }

  @Post('items')
  @ApiOperation({ summary: 'Add a pizza to the cart (sums quantity if already there)' })
  @ApiCreatedResponse({ type: CartResponseDto })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'Pizza not found' })
  addItem(@CurrentUser('id') userId: string, @Body() dto: AddCartItemDto) {
    return this.cartService.addItem(userId, dto);
  }

  @Patch('items/:pizzaId')
  @ApiOperation({ summary: 'Change the quantity of a pizza in the cart' })
  @ApiOkResponse({ type: CartResponseDto })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'Pizza is not in the cart' })
  updateItem(
    @CurrentUser('id') userId: string,
    @Param('pizzaId', ParseUUIDPipe) pizzaId: string,
    @Body() dto: UpdateCartItemDto,
  ) {
    return this.cartService.updateItem(userId, pizzaId, dto);
  }

  @Delete('items/:pizzaId')
  @ApiOperation({ summary: 'Remove a pizza from the cart' })
  @ApiOkResponse({ type: CartResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'Pizza is not in the cart' })
  removeItem(@CurrentUser('id') userId: string, @Param('pizzaId', ParseUUIDPipe) pizzaId: string) {
    return this.cartService.removeItem(userId, pizzaId);
  }
}
