import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { PaginationQueryDto } from '../src/common/pagination/pagination-query.dto';
import { RefreshTokenDto } from '../src/modules/auth/dto/refresh-token.dto';
import { RegisterDto } from '../src/modules/auth/dto/register.dto';
import { ChangePasswordDto } from '../src/modules/users/dto/change-password.dto';
import { AddCartItemDto } from '../src/modules/cart/dto/add-cart-item.dto';
import { UpdateCartItemDto } from '../src/modules/cart/dto/update-cart-item.dto';
import { CreateOrderDto } from '../src/modules/orders/dto/create-order.dto';
import { OrdersQueryDto } from '../src/modules/orders/dto/orders-query.dto';
import { CreatePizzaDto } from '../src/modules/pizzas/dto/create-pizza.dto';
import { TopPizzaQueryDto } from '../src/modules/analytics/dto/top-pizza-query.dto';

async function errorFields(cls: new () => object, body: object): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((e) => e.property);
}

const PIZZA_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('PaginationQueryDto', () => {
  it('accepts page and limit as query strings', async () => {
    expect(await errorFields(PaginationQueryDto, { page: '3', limit: '50' })).toEqual([]);
  });

  // A huge page made the OFFSET "1e+21", which PostgreSQL rejects with a syntax error (500).
  it.each(['0', '1000001', '100000000000000000000', '1.5'])('rejects page=%s', async (page) => {
    expect(await errorFields(PaginationQueryDto, { page })).toEqual(['page']);
  });

  it.each(['0', '101'])('rejects limit=%s', async (limit) => {
    expect(await errorFields(PaginationQueryDto, { limit })).toEqual(['limit']);
  });
});

describe('cart quantity DTOs', () => {
  it.each([0, -1, 1.5, 100, '2', null])('AddCartItemDto rejects quantity=%s', async (quantity) => {
    expect(await errorFields(AddCartItemDto, { pizzaId: PIZZA_ID, quantity })).toEqual([
      'quantity',
    ]);
  });

  it('AddCartItemDto rejects a non-UUID pizzaId', async () => {
    expect(await errorFields(AddCartItemDto, { pizzaId: 'nope', quantity: 1 })).toEqual([
      'pizzaId',
    ]);
  });

  it('AddCartItemDto accepts quantity 1..99', async () => {
    expect(await errorFields(AddCartItemDto, { pizzaId: PIZZA_ID, quantity: 1 })).toEqual([]);
    expect(await errorFields(AddCartItemDto, { pizzaId: PIZZA_ID, quantity: 99 })).toEqual([]);
  });

  it.each([0, -3, 2.5, 100, undefined])(
    'UpdateCartItemDto rejects quantity=%s',
    async (quantity) => {
      expect(await errorFields(UpdateCartItemDto, { quantity })).toEqual(['quantity']);
    },
  );
});

describe('CreateOrderDto', () => {
  const order = {
    address: 'Minsk, Nezavisimosti 1',
    deliveryMethod: 'DELIVERY',
    paymentMethod: 'CARD',
    comment: 'Call me',
  };

  it('accepts a full order', async () => {
    expect(await errorFields(CreateOrderDto, order)).toEqual([]);
  });

  it('requires the comment field (an empty string is allowed)', async () => {
    const withoutComment: Partial<typeof order> = { ...order };
    delete withoutComment.comment;
    expect(await errorFields(CreateOrderDto, withoutComment)).toEqual(['comment']);
    expect(await errorFields(CreateOrderDto, { ...order, comment: '' })).toEqual([]);
  });
});

describe('OrdersQueryDto.current', () => {
  it.each([
    ['true', true],
    ['false', false],
  ])('parses current=%s', async (value, expected) => {
    const dto = plainToInstance(OrdersQueryDto, { current: value });
    expect(await validate(dto)).toEqual([]);
    expect(dto.current).toBe(expected);
  });

  it('rejects a non-boolean value instead of treating it as false', async () => {
    expect(await errorFields(OrdersQueryDto, { current: 'yes' })).toEqual(['current']);
  });
});

describe('CreatePizzaDto.price', () => {
  it('rejects a price that would overflow order totals', async () => {
    expect(await errorFields(CreatePizzaDto, { name: 'X', price: 99_999_999 })).toEqual(['price']);
  });
});

// bcrypt uses only the first 72 BYTES of a password and silently drops the rest, so the limit
// must be counted in UTF-8 bytes: 72 Cyrillic letters are 144 bytes.
describe('password length in bytes', () => {
  const register = (password: string) => ({
    email: 'john@example.com',
    password,
    firstName: 'John',
    lastName: 'Doe',
  });

  it('accepts 72 ASCII characters', async () => {
    expect(await errorFields(RegisterDto, register('a'.repeat(72)))).toEqual([]);
  });

  it('rejects 37 Cyrillic letters (74 bytes) on register', async () => {
    expect(await errorFields(RegisterDto, register('ж'.repeat(37)))).toEqual(['password']);
  });

  it('rejects 37 Cyrillic letters (74 bytes) on password change', async () => {
    expect(
      await errorFields(ChangePasswordDto, { currentPassword: 'x', newPassword: 'ж'.repeat(37) }),
    ).toEqual(['newPassword']);
  });
});

describe('RefreshTokenDto', () => {
  // Real Cognito refresh tokens are encrypted JWE (five dot-separated parts), not a JWS.
  it('accepts an opaque Cognito refresh token', async () => {
    const jwe = [
      'eyJjdHkiOiJKV1QiLCJlbmMiOiJBMjU2R0NNIn0',
      'a'.repeat(342),
      'iv',
      'c'.repeat(1500),
      'tag',
    ];
    expect(await errorFields(RefreshTokenDto, { refreshToken: jwe.join('.') })).toEqual([]);
  });

  it.each(['', 'x'.repeat(8193)])('rejects an empty or oversized token', async (refreshToken) => {
    expect(await errorFields(RefreshTokenDto, { refreshToken })).toEqual(['refreshToken']);
  });
});

describe('TopPizzaQueryDto', () => {
  it.each(['2026-12', '1970-01', '9999-12'])('accepts month=%s', async (month) => {
    expect(await errorFields(TopPizzaQueryDto, { month })).toEqual([]);
  });

  // Date.UTC reads years 0-99 as 1900-1999: "0099-05" would silently report May 1999.
  it.each(['0099-05', '0000-01', '1969-12', '2026-13', '2026-1'])(
    'rejects month=%s',
    async (month) => {
      expect(await errorFields(TopPizzaQueryDto, { month })).toEqual(['month']);
    },
  );
});
