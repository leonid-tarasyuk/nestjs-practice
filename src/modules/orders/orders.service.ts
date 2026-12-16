import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, FindOptionsWhere, In, Repository } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { Role } from '../../common/enums/role.enum';
import { paginate, Paginated } from '../../common/pagination/paginated';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { CartService, roundMoney } from '../cart/cart.service';
import { PromoCode } from '../promo-codes/entities/promo-code.entity';
import { PromoCodesService } from '../promo-codes/promo-codes.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { OrdersQueryDto } from './dto/orders-query.dto';
import { OrderItem } from './entities/order-item.entity';
import { Order } from './entities/order.entity';
import { ACTIVE_ORDER_STATUSES, ORDER_STATUS_TRANSITIONS, OrderStatus } from './order.enums';

export interface OrdersFilter {
  userId?: string;
  statuses?: OrderStatus[];
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    private readonly dataSource: DataSource,
    private readonly cartService: CartService,
    private readonly promoCodesService: PromoCodesService,
  ) {}

  /** Turns the user's cart into an order in one transaction and empties the cart. */
  async checkout(userId: string, dto: CreateOrderDto): Promise<Order> {
    const order = await this.dataSource.transaction(async (manager) => {
      // Row locks on the cart: a concurrent quantity change either commits before this read
      // (and is ordered) or waits until the order is placed and the items are gone.
      const cartItems = await this.cartService.findItems(userId, manager, { lock: true });
      if (!cartItems.length) throw new BadRequestException('Cart is empty');

      let promo: PromoCode | null = null;
      if (dto.promoCode) {
        promo = await this.promoCodesService.getValidByCode(dto.promoCode, new Date(), manager);
      }

      const subtotal = roundMoney(
        cartItems.reduce((sum, item) => sum + item.pizza.price * item.quantity, 0),
      );
      const discount = promo ? roundMoney((subtotal * promo.discountPercent) / 100) : 0;

      const created = manager.create(Order, {
        userId,
        status: OrderStatus.PENDING,
        address: dto.address,
        deliveryMethod: dto.deliveryMethod,
        paymentMethod: dto.paymentMethod,
        comment: dto.comment,
        promoCodeId: promo?.id ?? null,
        subtotal,
        discount,
        total: roundMoney(subtotal - discount),
        items: cartItems.map((item) =>
          manager.create(OrderItem, {
            pizzaId: item.pizzaId,
            pizzaName: item.pizza.name,
            unitPrice: item.pizza.price,
            quantity: item.quantity,
          }),
        ),
      });
      const saved = await manager.save(created);

      // Safety net: if the items were deleted after they were read (e.g. by a cart change made
      // outside these locks), roll back instead of creating an order for a stale cart.
      const removed = await this.cartService.removeItems(
        userId,
        cartItems.map((item) => item.id),
        manager,
      );
      if (removed !== cartItems.length) {
        throw new ConflictException('Cart changed during checkout, please try again');
      }
      return saved;
    });

    this.logger.log(`Order ${order.id} placed by user ${userId}, total ${order.total}`);
    return order;
  }

  async findAll(query: PaginationQueryDto, filter: OrdersFilter = {}): Promise<Paginated<Order>> {
    const where: FindOptionsWhere<Order> = {};
    if (filter.userId) where.userId = filter.userId;
    if (filter.statuses?.length) where.status = In(filter.statuses);

    const [items, total] = await this.orders.findAndCount({
      where,
      relations: { items: true },
      order: { createdAt: 'DESC' },
      skip: query.skip,
      take: query.limit,
    });
    return paginate(items, total, query.page, query.limit);
  }

  /** Admin list: `current=true` for orders in progress, or `status` for one status (not both). */
  async findAllForAdmin(query: OrdersQueryDto): Promise<Paginated<Order>> {
    if (query.current && query.status) {
      throw new BadRequestException('Use either "current" or "status", not both');
    }
    const statuses = query.current ? ACTIVE_ORDER_STATUSES : query.status ? [query.status] : [];
    return this.findAll(query, { statuses });
  }

  /** Admins can open any order; users only their own (404 otherwise, to avoid leaking ids). */
  async findOneForUser(user: AuthUser, id: string): Promise<Order> {
    const order = await this.orders.findOne({ where: { id }, relations: { items: true } });
    if (!order || (user.role !== Role.ADMIN && order.userId !== user.id)) {
      throw new NotFoundException('Order not found');
    }
    return order;
  }

  async updateStatus(id: string, status: OrderStatus): Promise<Order> {
    const order = await this.orders.findOne({ where: { id } });
    if (!order) throw new NotFoundException('Order not found');
    if (!ORDER_STATUS_TRANSITIONS[order.status].includes(status)) {
      throw new BadRequestException(`Cannot change order status from ${order.status} to ${status}`);
    }
    const previous = order.status;
    // Compare-and-set: matches only while the status is still the one validated above, so of two
    // concurrent changes (e.g. CANCELLED and CONFIRMED from PENDING) only the first one applies.
    const result = await this.orders.update({ id, status: previous }, { status });
    if (result.affected !== 1) {
      throw new ConflictException('Order status was changed concurrently, please reload the order');
    }
    this.logger.log(`Order ${id} status changed ${previous} -> ${status}`);
    return this.orders.findOneOrFail({ where: { id } }); // fresh status and updatedAt
  }
}
