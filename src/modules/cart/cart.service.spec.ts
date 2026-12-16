import { BadRequestException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Pizza } from '../pizzas/entities/pizza.entity';
import { CartService } from './cart.service';
import { CartItem } from './entities/cart-item.entity';

const USER_ID = '11111111-1111-1111-1111-111111111111';

const margherita = {
  id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  name: 'Margherita',
  price: 12.5,
} as Pizza;
const pepperoni = {
  id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  name: 'Pepperoni',
  price: 14.99,
} as Pizza;

const cartItem = (pizza: Pizza, quantity: number): CartItem =>
  ({ id: `item-${pizza.id}`, userId: USER_ID, pizzaId: pizza.id, pizza, quantity }) as CartItem;

describe('CartService', () => {
  let repo: {
    find: ReturnType<typeof vi.fn>;
    findOne: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    query: ReturnType<typeof vi.fn>;
  };
  let pizzasService: { findOne: ReturnType<typeof vi.fn> };
  let service: CartService;

  beforeEach(() => {
    repo = {
      find: vi.fn().mockResolvedValue([]),
      findOne: vi.fn().mockResolvedValue(null),
      save: vi.fn(async (entity) => entity),
      create: vi.fn((data) => ({ ...data })),
      remove: vi.fn(async (entity) => entity),
      delete: vi.fn().mockResolvedValue({ affected: 0 }),
      query: vi.fn().mockResolvedValue([{ id: 'item-1' }]),
    };
    pizzasService = { findOne: vi.fn().mockResolvedValue(margherita) };
    service = new CartService(repo as never, pizzasService as never);
  });

  describe('getCart', () => {
    it('returns an empty cart', async () => {
      await expect(service.getCart(USER_ID)).resolves.toEqual({
        items: [],
        totalQuantity: 0,
        totalPrice: 0,
      });
      expect(repo.find).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: USER_ID } }),
      );
    });

    it('sums quantities and prices of all items', async () => {
      const items = [cartItem(margherita, 2), cartItem(pepperoni, 1)];
      repo.find.mockResolvedValue(items);

      const cart = await service.getCart(USER_ID);

      expect(cart.items).toEqual(items);
      expect(cart.totalQuantity).toBe(3);
      expect(cart.totalPrice).toBe(39.99);
    });
  });

  describe('findItems', () => {
    it('reads without locks by default', async () => {
      await service.findItems(USER_ID);
      expect(repo.find.mock.calls[0][0]).not.toHaveProperty('lock');
    });

    // Checkout locks the cart rows, so a concurrent quantity change waits for the order
    // (or the order sees the committed new quantity) instead of being silently lost.
    it('locks the cart rows (not the joined pizzas) FOR UPDATE when asked', async () => {
      await service.findItems(USER_ID, undefined, { lock: true });
      expect(repo.find.mock.calls[0][0]).toMatchObject({
        lock: { mode: 'pessimistic_write', tables: ['cart_items'] },
      });
    });
  });

  describe('getCart with a pizza deleted concurrently', () => {
    it('skips an item whose pizza is no longer loadable instead of failing with 500', async () => {
      const orphan = { ...cartItem(pepperoni, 1), pizza: null } as unknown as CartItem;
      repo.find.mockResolvedValue([cartItem(margherita, 2), orphan]);

      const cart = await service.getCart(USER_ID);

      expect(cart.items).toHaveLength(1);
      expect(cart.totalQuantity).toBe(2);
      expect(cart.totalPrice).toBe(25);
    });
  });

  describe('addItem', () => {
    // One INSERT ... ON CONFLICT DO UPDATE keeps concurrent adds of the same pizza safe:
    // no unique-violation 409 and no lost quantity update.
    it('adds the pizza with one atomic upsert and returns the cart', async () => {
      repo.find.mockResolvedValue([cartItem(margherita, 2)]);

      const cart = await service.addItem(USER_ID, { pizzaId: margherita.id, quantity: 2 });

      expect(pizzasService.findOne).toHaveBeenCalledWith(margherita.id);
      expect(repo.query).toHaveBeenCalledTimes(1);
      const [sql, params] = repo.query.mock.calls[0];
      expect(sql).toMatch(/ON CONFLICT \("user_id", "pizza_id"\) DO UPDATE/);
      expect(sql).toMatch(/"cart_items"\."quantity" \+ EXCLUDED\."quantity" <= \$4/);
      // Only a non-deleted pizza can be inserted, and its row is share-locked, so a concurrent
      // PizzasService.remove (FOR UPDATE) either runs entirely before or entirely after the insert.
      expect(sql).toMatch(/"deleted_at" IS NULL/);
      expect(sql).toMatch(/FOR SHARE/);
      expect(params).toEqual([USER_ID, margherita.id, 2, 99]);
      expect(cart.totalQuantity).toBe(2);
    });

    it('rejects with 400 when the total quantity would exceed 99 (upsert changed no row)', async () => {
      repo.query.mockResolvedValue([]);
      pizzasService.findOne.mockResolvedValue(margherita); // the pizza still exists

      await expect(
        service.addItem(USER_ID, { pizzaId: margherita.id, quantity: 2 }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('returns 404 when the pizza was deleted between the check and the insert', async () => {
      repo.query.mockResolvedValue([]);
      pizzasService.findOne
        .mockResolvedValueOnce(margherita)
        .mockRejectedValueOnce(new NotFoundException('Pizza not found'));

      await expect(
        service.addItem(USER_ID, { pizzaId: margherita.id, quantity: 1 }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('returns 404 for an unknown pizza and writes nothing', async () => {
      pizzasService.findOne.mockRejectedValue(new NotFoundException('Pizza not found'));

      await expect(
        service.addItem(USER_ID, { pizzaId: pepperoni.id, quantity: 1 }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(repo.query).not.toHaveBeenCalled();
    });
  });

  describe('updateItem', () => {
    it('sets the new quantity', async () => {
      repo.findOne.mockResolvedValue(cartItem(margherita, 2));

      await service.updateItem(USER_ID, margherita.id, { quantity: 7 });

      expect(repo.findOne).toHaveBeenCalledWith({
        where: { userId: USER_ID, pizzaId: margherita.id },
      });
      expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ quantity: 7 }));
    });

    it('returns 404 when the pizza is not in the cart', async () => {
      await expect(
        service.updateItem(USER_ID, margherita.id, { quantity: 7 }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(repo.save).not.toHaveBeenCalled();
    });
  });

  describe('removeItems', () => {
    it('deletes the given items of the user and returns how many were deleted', async () => {
      const manager = { getRepository: vi.fn(() => repo) };
      repo.delete.mockResolvedValue({ affected: 2 });

      const deleted = await service.removeItems(USER_ID, ['i1', 'i2'], manager as never);

      expect(deleted).toBe(2);
      expect(repo.delete).toHaveBeenCalledWith({ userId: USER_ID, id: expect.anything() });
    });
  });

  describe('removeItem', () => {
    it('removes the item from the cart', async () => {
      const item = cartItem(margherita, 2);
      repo.findOne.mockResolvedValue(item);

      await service.removeItem(USER_ID, margherita.id);

      expect(repo.remove).toHaveBeenCalledWith(item);
    });

    it('returns 404 when the pizza is not in the cart', async () => {
      await expect(service.removeItem(USER_ID, margherita.id)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(repo.remove).not.toHaveBeenCalled();
    });
  });
});
