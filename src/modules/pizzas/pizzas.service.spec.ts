import { InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CartItem } from '../cart/entities/cart-item.entity';
import { Pizza } from './entities/pizza.entity';
import { PizzasService } from './pizzas.service';

describe('PizzasService.remove', () => {
  let manager: {
    findOne: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    softDelete: ReturnType<typeof vi.fn>;
  };
  let storage: { delete: ReturnType<typeof vi.fn> };
  let service: PizzasService;

  beforeEach(() => {
    manager = {
      findOne: vi.fn().mockResolvedValue({ id: 'pz1', imagePath: 'pizzas/a.png' } as Pizza),
      delete: vi.fn(),
      update: vi.fn(),
      softDelete: vi.fn(),
    };
    storage = { delete: vi.fn().mockResolvedValue(undefined) };
    const dataSource = { transaction: vi.fn((cb) => cb(manager)) };
    service = new PizzasService({} as never, {} as never, storage as never, dataSource as never);
  });

  // The lock makes a concurrent "add to cart" (which share-locks the pizza) wait,
  // so no cart item can be created for a pizza that is being deleted.
  it('locks the pizza row FOR UPDATE before clearing carts', async () => {
    await service.remove('pz1');

    expect(manager.findOne).toHaveBeenCalledWith(Pizza, {
      where: { id: 'pz1' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(manager.findOne.mock.invocationCallOrder[0]).toBeLessThan(
      manager.delete.mock.invocationCallOrder[0],
    );
    expect(manager.delete).toHaveBeenCalledWith(CartItem, { pizzaId: 'pz1' });
    expect(manager.softDelete).toHaveBeenCalledWith(Pizza, { id: 'pz1' });
    expect(storage.delete).toHaveBeenCalledWith('pizzas/a.png');
  });

  it('returns 404 for an unknown pizza', async () => {
    manager.findOne.mockResolvedValue(null);
    await expect(service.remove('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rolls back (throws) when the image cannot be deleted', async () => {
    storage.delete.mockRejectedValue(new Error('EACCES'));
    await expect(service.remove('pz1')).rejects.toBeInstanceOf(InternalServerErrorException);
  });
});

// Minimal valid PNG signature, enough for the magic-byte check.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe('PizzasService.uploadImage', () => {
  let manager: { findOne: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
  let storage: { save: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
  let repo: { findOne: ReturnType<typeof vi.fn> };
  let dataSource: { transaction: ReturnType<typeof vi.fn> };
  let service: PizzasService;

  beforeEach(() => {
    manager = {
      findOne: vi.fn().mockResolvedValue({ id: 'pz1', imagePath: 'pizzas/old.png' } as Pizza),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
    };
    storage = {
      save: vi.fn().mockResolvedValue('pizzas/new.png'),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    repo = {
      findOne: vi.fn().mockResolvedValue({ id: 'pz1', imagePath: 'pizzas/new.png' } as Pizza),
    };
    dataSource = { transaction: vi.fn((cb) => cb(manager)) };
    service = new PizzasService(repo as never, {} as never, storage as never, dataSource as never);
  });

  // The row lock serialises uploads with each other and with remove(): the old path read here
  // is the one being replaced, and a deleted pizza (not found by findOne) gets no new file.
  it('locks the pizza row, then saves the file and the new path; old file deleted after commit', async () => {
    const pizza = await service.uploadImage('pz1', { buffer: PNG });

    expect(manager.findOne).toHaveBeenCalledWith(Pizza, {
      where: { id: 'pz1' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(manager.findOne.mock.invocationCallOrder[0]).toBeLessThan(
      storage.save.mock.invocationCallOrder[0],
    );
    expect(manager.update).toHaveBeenCalledWith(
      Pizza,
      { id: 'pz1' },
      { imagePath: 'pizzas/new.png' },
    );
    expect(storage.delete).toHaveBeenCalledWith('pizzas/old.png');
    expect(pizza.imagePath).toBe('pizzas/new.png');
  });

  it('returns 404 and stores no file for a missing or deleted pizza', async () => {
    manager.findOne.mockResolvedValue(null);

    await expect(service.uploadImage('pz1', { buffer: PNG })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(storage.save).not.toHaveBeenCalled();
  });

  it('deletes the new file and keeps the old one when the transaction fails', async () => {
    dataSource.transaction.mockImplementation(async (cb) => {
      await cb(manager);
      throw new Error('commit failed');
    });

    await expect(service.uploadImage('pz1', { buffer: PNG })).rejects.toThrow('commit failed');
    expect(storage.delete).toHaveBeenCalledWith('pizzas/new.png');
    expect(storage.delete).not.toHaveBeenCalledWith('pizzas/old.png');
  });
});

describe('PizzasService.findAll', () => {
  // Names are not unique; without a unique tie-breaker rows can repeat or vanish between pages.
  it('orders by name and then by id for stable pagination', async () => {
    const repo = { findAndCount: vi.fn().mockResolvedValue([[], 0]) };
    const service = new PizzasService(repo as never, {} as never, {} as never, {} as never);

    await service.findAll({ page: 1, limit: 20, skip: 0 } as never);

    expect(repo.findAndCount.mock.calls[0][0].order).toEqual({ name: 'ASC', id: 'ASC' });
  });
});
