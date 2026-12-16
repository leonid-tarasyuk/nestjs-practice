import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { IngredientDto } from './dto/ingredient.dto';
import { Ingredient } from './entities/ingredient.entity';

@Injectable()
export class IngredientsService {
  constructor(@InjectRepository(Ingredient) private readonly ingredients: Repository<Ingredient>) {}

  findAll(): Promise<Ingredient[]> {
    return this.ingredients.find({ order: { name: 'ASC' } });
  }

  create(dto: IngredientDto): Promise<Ingredient> {
    return this.ingredients.save(this.ingredients.create(dto));
  }

  async update(id: string, dto: IngredientDto): Promise<Ingredient> {
    const ingredient = await this.ingredients.findOne({ where: { id } });
    if (!ingredient) throw new NotFoundException('Ingredient not found');
    ingredient.name = dto.name;
    return this.ingredients.save(ingredient);
  }

  async remove(id: string): Promise<void> {
    const result = await this.ingredients.delete({ id });
    if (!result.affected) throw new NotFoundException('Ingredient not found');
  }

  /** Loads ingredients by ids and fails if any id is unknown. */
  async findByIds(ids: string[]): Promise<Ingredient[]> {
    if (!ids.length) return [];
    const found = await this.ingredients.findBy({ id: In(ids) });
    if (found.length !== ids.length) {
      const missing = ids.filter((id) => !found.some((i) => i.id === id));
      throw new BadRequestException(`Unknown ingredient ids: ${missing.join(', ')}`);
    }
    return found;
  }
}
