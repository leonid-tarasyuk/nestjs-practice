import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { PizzasService } from '../pizzas/pizzas.service';
import { AddCartItemDto, MAX_ITEM_QUANTITY } from './dto/add-cart-item.dto';
import { CartResponseDto } from './dto/cart-response.dto';
import { UpdateCartItemDto } from './dto/update-cart-item.dto';
import { CartItem } from './entities/cart-item.entity';

/**
 * Adds to the quantity in one statement, so concurrent adds of the same pizza neither hit the
 * unique constraint nor lose an update. The WHERE keeps the 99 cap: if the sum would exceed it,
 * no row is inserted or updated and RETURNING is empty.
 *
 * The row comes from the pizza itself: only a non-deleted pizza yields a row, and FOR SHARE locks
 * it. PizzasService.remove takes FOR UPDATE on the same row before clearing carts, so the two
 * serialize: either the insert happens first and the delete then removes it from the cart, or
 * the delete commits first and the insert finds a deleted pizza and inserts nothing.
 */
const UPSERT_CART_ITEM_SQL = `
  INSERT INTO "cart_items" ("user_id", "pizza_id", "quantity")
  SELECT $1, p."id", $3
  FROM "pizzas" p
  WHERE p."id" = $2 AND p."deleted_at" IS NULL
  FOR SHARE
  ON CONFLICT ("user_id", "pizza_id") DO UPDATE
    SET "quantity" = "cart_items"."quantity" + EXCLUDED."quantity"
    WHERE "cart_items"."quantity" + EXCLUDED."quantity" <= $4
  RETURNING "id"`;

/** Money is kept with 2 decimals; rounding removes floating point noise. */
export const roundMoney = (value: number) => Math.round(value * 100) / 100;

@Injectable()
export class CartService {
  private readonly logger = new Logger(CartService.name);

  constructor(
    @InjectRepository(CartItem) private readonly cartItems: Repository<CartItem>,
    private readonly pizzasService: PizzasService,
  ) {}

  async getCart(userId: string): Promise<CartResponseDto> {
    const items = await this.findItems(userId);
    // findItems already drops items of deleted pizzas, so price math never hits a null pizza.
    return {
      items,
      totalQuantity: items.reduce((sum, item) => sum + item.quantity, 0),
      totalPrice: roundMoney(
        items.reduce((sum, item) => sum + item.pizza.price * item.quantity, 0),
      ),
    };
  }

  /** Adds a pizza; if it is already in the cart, the quantities are summed. */
  async addItem(userId: string, dto: AddCartItemDto): Promise<CartResponseDto> {
    await this.pizzasService.findOne(dto.pizzaId); // 404 if the pizza does not exist

    const rows: { id: string }[] = await this.cartItems.query(UPSERT_CART_ITEM_SQL, [
      userId,
      dto.pizzaId,
      dto.quantity,
      MAX_ITEM_QUANTITY,
    ]);
    if (!rows.length) {
      // Nothing written: either the pizza was deleted meanwhile (404) or the cap was hit (400).
      await this.pizzasService.findOne(dto.pizzaId);
      throw new BadRequestException(`Quantity of one pizza cannot exceed ${MAX_ITEM_QUANTITY}`);
    }

    this.logger.log(`User ${userId} added ${dto.quantity} x pizza ${dto.pizzaId} to cart`);
    return this.getCart(userId);
  }

  async updateItem(
    userId: string,
    pizzaId: string,
    dto: UpdateCartItemDto,
  ): Promise<CartResponseDto> {
    const item = await this.getItem(userId, pizzaId);
    item.quantity = dto.quantity;
    await this.cartItems.save(item);
    this.logger.log(`User ${userId} set pizza ${pizzaId} quantity to ${dto.quantity}`);
    return this.getCart(userId);
  }

  async removeItem(userId: string, pizzaId: string): Promise<CartResponseDto> {
    const item = await this.getItem(userId, pizzaId);
    await this.cartItems.remove(item);
    this.logger.log(`User ${userId} removed pizza ${pizzaId} from cart`);
    return this.getCart(userId);
  }

  /**
   * Cart items with their pizzas; pass `manager` to read inside a transaction.
   * `lock: true` takes FOR UPDATE on the cart rows only (the pizza join is not locked), so a
   * concurrent quantity change waits until that transaction ends.
   * Items whose pizza is soft-deleted (the join yields null) are skipped as a safety net:
   * PizzasService.remove clears them from carts, so normally there are none.
   */
  async findItems(
    userId: string,
    manager?: EntityManager,
    options: { lock?: boolean } = {},
  ): Promise<CartItem[]> {
    const repo = manager ? manager.getRepository(CartItem) : this.cartItems;
    const items = await repo.find({
      where: { userId },
      relations: { pizza: true },
      order: { createdAt: 'ASC' },
      ...(options.lock && {
        lock: { mode: 'pessimistic_write' as const, tables: ['cart_items'] },
      }),
    });
    const live = items.filter((item) => item.pizza);
    if (live.length !== items.length) {
      this.logger.warn(`Cart of user ${userId} has items of deleted pizzas; they are ignored`);
    }
    return live;
  }

  /**
   * Deletes exactly the given cart items of the user and returns how many rows were deleted.
   * Callers compare the count to detect that a concurrent transaction already removed them.
   */
  async removeItems(userId: string, ids: string[], manager?: EntityManager): Promise<number> {
    const repo = manager ? manager.getRepository(CartItem) : this.cartItems;
    const result = await repo.delete({ userId, id: In(ids) });
    return result.affected ?? 0;
  }

  private async getItem(userId: string, pizzaId: string): Promise<CartItem> {
    const item = await this.cartItems.findOne({ where: { userId, pizzaId } });
    if (!item) throw new NotFoundException('Pizza is not in the cart');
    return item;
  }
}
