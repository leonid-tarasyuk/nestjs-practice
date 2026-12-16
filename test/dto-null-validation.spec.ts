import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreatePizzaDto } from '../src/modules/pizzas/dto/create-pizza.dto';
import { UpdatePizzaDto } from '../src/modules/pizzas/dto/update-pizza.dto';
import { UpdateProfileDto } from '../src/modules/users/dto/update-profile.dto';

async function errorFields(cls: new () => object, body: object): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, body), { whitelist: true });
  return errors.map((e) => e.property);
}

// Optional fields map to NOT NULL columns: an explicit null must be a 400, not a DB error (500).
describe('optional DTO fields reject explicit null', () => {
  it('UpdateProfileDto.firstName / lastName', async () => {
    expect(await errorFields(UpdateProfileDto, { firstName: null, lastName: null })).toEqual([
      'firstName',
      'lastName',
    ]);
  });

  it('UpdateProfileDto still allows omitted fields', async () => {
    expect(await errorFields(UpdateProfileDto, {})).toEqual([]);
  });

  it('CreatePizzaDto.description / ingredientIds', async () => {
    expect(
      await errorFields(CreatePizzaDto, {
        name: 'Margherita',
        price: 10,
        description: null,
        ingredientIds: null,
      }),
    ).toEqual(['description', 'ingredientIds']);
  });

  it('UpdatePizzaDto.name / price', async () => {
    expect(await errorFields(UpdatePizzaDto, { name: null, price: null })).toEqual([
      'name',
      'price',
    ]);
  });

  it('UpdatePizzaDto still allows a partial body', async () => {
    expect(await errorFields(UpdatePizzaDto, { description: 'New' })).toEqual([]);
  });
});
