import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiAuth } from '../../common/decorators/api-auth.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { ErrorResponseDto } from '../../common/filters/error-response.dto';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { PaginatedDto } from '../../common/pagination/paginated';
import { CreateOrderDto } from './dto/create-order.dto';
import { OrdersQueryDto } from './dto/orders-query.dto';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { Order } from './entities/order.entity';
import { OrdersService } from './orders.service';

@ApiTags('Orders')
@ApiAuth()
@ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'Missing or invalid token' })
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post()
  @ApiOperation({ summary: 'Place an order from the current cart' })
  @ApiCreatedResponse({ type: Order })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: 'Validation failed, empty cart or promo code not valid now',
  })
  @ApiConflictResponse({ type: ErrorResponseDto, description: 'Cart changed during checkout' })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'Promo code not found' })
  checkout(@CurrentUser('id') userId: string, @Body() dto: CreateOrderDto) {
    return this.ordersService.checkout(userId, dto);
  }

  @Get('my')
  @ApiOperation({ summary: 'List own orders with their statuses' })
  @ApiOkResponse({ type: PaginatedDto(Order) })
  findMine(@CurrentUser('id') userId: string, @Query() query: PaginationQueryDto) {
    return this.ordersService.findAll(query, { userId });
  }

  @Get()
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: '[Admin] List all orders; use current=true for orders in progress' })
  @ApiOkResponse({ type: PaginatedDto(Order) })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: '"current" combined with "status"',
  })
  findAll(@Query() query: OrdersQueryDto) {
    return this.ordersService.findAllForAdmin(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get an order (own order, or any order for admins)' })
  @ApiOkResponse({ type: Order })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  findOne(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.ordersService.findOneForUser(user, id);
  }

  @Patch(':id/status')
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: '[Admin] Change order status',
    description:
      'PENDING → CONFIRMED → DELIVERING → DELIVERED; CANCELLED from any non-final status.',
  })
  @ApiOkResponse({ type: Order })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: 'Transition not allowed' })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  updateStatus(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateOrderStatusDto) {
    return this.ordersService.updateStatus(id, dto.status);
  }
}
