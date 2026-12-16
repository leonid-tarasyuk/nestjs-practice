import { BadRequestException, ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CartItem } from '../cart/entities/cart-item.entity';
import { Pizza } from '../pizzas/entities/pizza.entity';
import { PromoCode } from '../promo-codes/entities/promo-code.entity';
import { Order } from './entities/order.entity';
import { DeliveryMethod, OrderStatus, PaymentMethod } from './order.enums';
import { OrdersService } from './orders.service';

const USER_ID = 'u1';
const margherita = { id: 'pz1', name: 'Margherita', price: 12.5 } as Pizza;
const pepperoni = { id: 'pz2', name: 'Pepperoni', price: 14.99 } as Pizza;
const item = (pizza: Pizza, quantity: number) =>
  ({ id: `ci-${pizza.id}`, userId: USER_ID, pizzaId: pizza.id, pizza, quantity }) as CartItem;

const orderDto = {
  address: 'Minsk, Nezavisimosti 1',
  deliveryMethod: DeliveryMethod.DELIVERY,
  paymentMethod: PaymentMethod.CARD,
  comment: 'Call me',
};

describe('OrdersService', () => {
  let manager: { create: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> };
  let dataSource: { transaction: ReturnType<typeof vi.fn> };
  let cartService: { findItems: ReturnType<typeof vi.fn>; removeItems: ReturnType<typeof vi.fn> };
  let promoCodesService: { getValidByCode: ReturnType<typeof vi.fn> };
  let ordersRepo: { findOne: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> };
  let service: OrdersService;

  beforeEach(() => {
    manager = {
      create: vi.fn((_entity, data) => ({ ...data })),
      save: vi.fn(async (entity) => ({ id: 'o1', ...entity })),
    };
    dataSource = { transaction: vi.fn((cb) => cb(manager)) };
    cartService = {
      findItems: vi.fn().mockResolvedValue([]),
      removeItems: vi.fn(async (_userId: string, ids: string[]) => ids.length),
    };
    promoCodesService = { getValidByCode: vi.fn() };
    ordersRepo = { findOne: vi.fn(), save: vi.fn(async (o) => o) };
    service = new OrdersService(
      ordersRepo as never,
      dataSource as never,
      cartService as never,
      promoCodesService as never,
    );
  });

  describe('checkout', () => {
    it('rejects an empty cart with 400', async () => {
      await expect(service.checkout(USER_ID, orderDto)).rejects.toBeInstanceOf(BadRequestException);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('computes totals without a promo code and clears the cart', async () => {
      cartService.findItems.mockResolvedValue([item(margherita, 2)]);

      const order = await service.checkout(USER_ID, orderDto);

      expect(order).toMatchObject({
        userId: USER_ID,
        subtotal: 25,
        discount: 0,
        total: 25,
        promoCodeId: null,
        ...orderDto,
      });
      expect(order.items).toEqual([
        expect.objectContaining({
          pizzaId: 'pz1',
          pizzaName: 'Margherita',
          unitPrice: 12.5,
          quantity: 2,
        }),
      ]);
      expect(cartService.removeItems).toHaveBeenCalledWith(USER_ID, ['ci-pz1'], manager);
    });

    it('reads the cart items with a row lock inside the transaction', async () => {
      cartService.findItems.mockResolvedValue([item(margherita, 1)]);

      await service.checkout(USER_ID, orderDto);

      expect(cartService.findItems).toHaveBeenCalledWith(USER_ID, manager, { lock: true });
    });

    it('rejects with 409 when a concurrent checkout already took the cart items', async () => {
      cartService.findItems.mockResolvedValue([item(margherita, 2), item(pepperoni, 1)]);
      // The parallel transaction committed first, so our DELETE finds fewer rows.
      cartService.removeItems.mockResolvedValue(0);

      await expect(service.checkout(USER_ID, orderDto)).rejects.toBeInstanceOf(ConflictException);
    });

    it('applies a 15% promo code', async () => {
      cartService.findItems.mockResolvedValue([item(margherita, 2), item(pepperoni, 1)]);
      promoCodesService.getValidByCode.mockResolvedValue({
        id: 'promo1',
        discountPercent: 15,
      } as PromoCode);

      const order = await service.checkout(USER_ID, { ...orderDto, promoCode: 'WINTER15' });

      expect(promoCodesService.getValidByCode).toHaveBeenCalledWith(
        'WINTER15',
        expect.any(Date),
        manager,
      );
      expect(order).toMatchObject({
        subtotal: 39.99,
        discount: 6,
        total: 33.99,
        promoCodeId: 'promo1',
      });
    });
  });

  describe('findAllForAdmin', () => {
    const page = { page: 1, limit: 20, skip: 0 };

    beforeEach(() => {
      Object.assign(ordersRepo, { findAndCount: vi.fn().mockResolvedValue([[], 0]) });
    });

    it('filters by the active statuses when current=true', async () => {
      await service.findAllForAdmin({ ...page, current: true } as never);
      const [options] = (ordersRepo as never as { findAndCount: ReturnType<typeof vi.fn> })
        .findAndCount.mock.calls[0];
      expect(options.where.status.value).toEqual([
        OrderStatus.PENDING,
        OrderStatus.CONFIRMED,
        OrderStatus.DELIVERING,
      ]);
    });

    it('filters by a single status', async () => {
      await service.findAllForAdmin({ ...page, status: OrderStatus.DELIVERED } as never);
      const [options] = (ordersRepo as never as { findAndCount: ReturnType<typeof vi.fn> })
        .findAndCount.mock.calls[0];
      expect(options.where.status.value).toEqual([OrderStatus.DELIVERED]);
    });

    it('rejects current=true combined with status instead of silently ignoring status', async () => {
      await expect(
        service.findAllForAdmin({ ...page, current: true, status: OrderStatus.DELIVERED } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('updateStatus', () => {
    let update: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      update = vi.fn().mockResolvedValue({ affected: 1 });
      Object.assign(ordersRepo, { update });
    });

    // The UPDATE only matches while the order still has the status the transition was checked
    // against, so two concurrent changes cannot both pass (e.g. CANCELLED and then CONFIRMED).
    it('moves PENDING to CONFIRMED with a compare-and-set update', async () => {
      ordersRepo.findOne.mockResolvedValue({ id: 'o1', status: OrderStatus.PENDING } as Order);
      Object.assign(ordersRepo, {
        findOneOrFail: vi.fn().mockResolvedValue({ id: 'o1', status: OrderStatus.CONFIRMED }),
      });

      const order = await service.updateStatus('o1', OrderStatus.CONFIRMED);

      expect(order.status).toBe(OrderStatus.CONFIRMED);
      expect(update).toHaveBeenCalledWith(
        { id: 'o1', status: OrderStatus.PENDING },
        { status: OrderStatus.CONFIRMED },
      );
    });

    it('rejects with 409 when the status was changed concurrently', async () => {
      ordersRepo.findOne.mockResolvedValue({ id: 'o1', status: OrderStatus.PENDING } as Order);
      update.mockResolvedValue({ affected: 0 });

      await expect(service.updateStatus('o1', OrderStatus.CONFIRMED)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('rejects DELIVERED to PENDING with 400', async () => {
      ordersRepo.findOne.mockResolvedValue({ id: 'o1', status: OrderStatus.DELIVERED } as Order);

      await expect(service.updateStatus('o1', OrderStatus.PENDING)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(update).not.toHaveBeenCalled();
    });
  });
});
