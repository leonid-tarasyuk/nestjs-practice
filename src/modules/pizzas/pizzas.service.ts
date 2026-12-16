import {
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { paginate, Paginated } from '../../common/pagination/paginated';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { CartItem } from '../cart/entities/cart-item.entity';
import { StorageService } from '../storage/storage.service';
import { CreatePizzaDto } from './dto/create-pizza.dto';
import { UpdatePizzaDto } from './dto/update-pizza.dto';
import { Pizza } from './entities/pizza.entity';
import { detectImageExtension } from './image-validation';
import { IngredientsService } from './ingredients.service';

const IMAGE_FOLDER = 'pizzas';

@Injectable()
export class PizzasService {
  private readonly logger = new Logger(PizzasService.name);

  constructor(
    @InjectRepository(Pizza) private readonly pizzas: Repository<Pizza>,
    private readonly ingredientsService: IngredientsService,
    private readonly storage: StorageService,
    private readonly dataSource: DataSource,
  ) {}

  async findAll(query: PaginationQueryDto): Promise<Paginated<Pizza>> {
    const [items, total] = await this.pizzas.findAndCount({
      relations: { ingredients: true },
      order: { name: 'ASC', id: 'ASC' }, // id: a unique tie-breaker for stable pages
      skip: query.skip,
      take: query.limit,
    });
    return paginate(items, total, query.page, query.limit);
  }

  async findOne(id: string): Promise<Pizza> {
    const pizza = await this.pizzas.findOne({ where: { id }, relations: { ingredients: true } });
    if (!pizza) throw new NotFoundException('Pizza not found');
    return pizza;
  }

  async create(dto: CreatePizzaDto): Promise<Pizza> {
    const { ingredientIds = [], ...fields } = dto;
    const pizza = this.pizzas.create({
      ...fields,
      ingredients: await this.ingredientsService.findByIds(ingredientIds),
    });
    const saved = await this.pizzas.save(pizza);
    this.logger.log(`Pizza created: ${saved.id} (${saved.name})`);
    return saved;
  }

  async update(id: string, dto: UpdatePizzaDto): Promise<Pizza> {
    const pizza = await this.findOne(id);
    const { ingredientIds, ...fields } = dto;
    Object.assign(pizza, fields);
    if (ingredientIds) {
      pizza.ingredients = await this.ingredientsService.findByIds(ingredientIds);
    }
    const saved = await this.pizzas.save(pizza);
    this.logger.log(`Pizza updated: ${id}`);
    return saved;
  }

  /**
   * Stores the new image and points the pizza at it while holding the pizza row lock, so
   * concurrent uploads and remove() are serialised: the old path read here is really the one
   * being replaced, and a pizza deleted meanwhile is not found (404) and gets no file.
   * The new file is removed if the transaction fails; the old one only after a successful commit.
   */
  async uploadImage(id: string, file: { buffer: Buffer }): Promise<Pizza> {
    const ext = detectImageExtension(file.buffer);
    let newPath: string | null = null;
    let oldPath: string | null;
    try {
      oldPath = await this.dataSource.transaction(async (manager) => {
        const pizza = await manager.findOne(Pizza, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!pizza) throw new NotFoundException('Pizza not found');

        newPath = await this.storage.save(IMAGE_FOLDER, `image${ext}`, file.buffer);
        await manager.update(Pizza, { id }, { imagePath: newPath });
        return pizza.imagePath;
      });
    } catch (err) {
      const orphan: string | null = newPath;
      if (orphan) await this.storage.delete(orphan).catch(() => undefined); // don't leave orphans
      throw err;
    }

    if (oldPath) {
      // Best effort: a stale old file must not fail the upload.
      await this.storage
        .delete(oldPath)
        .catch((err: Error) =>
          this.logger.warn(`Could not delete old image ${oldPath}: ${err.message}`),
        );
    }
    this.logger.log(`Pizza ${id} image set to ${newPath}`);
    return this.findOne(id);
  }

  /**
   * Soft-deletes a pizza and physically deletes its image inside one transaction.
   * The file is deleted last: if that fails, every DB change is rolled back.
   * Known limit: a file system is not transactional. If COMMIT itself fails after the file was
   * deleted, the pizza stays active without its image (imagePath points to a missing file and
   * the client shows no picture); re-uploading the image fixes it. See README, Design notes.
   */
  async remove(id: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      // FOR UPDATE: waits for an in-flight "add to cart" (FOR SHARE on this row) and blocks new
      // ones until commit, so no cart item can appear for a pizza being deleted.
      const pizza = await manager.findOne(Pizza, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!pizza) throw new NotFoundException('Pizza not found');

      await manager.delete(CartItem, { pizzaId: id });
      await manager.update(Pizza, { id }, { imagePath: null });
      await manager.softDelete(Pizza, { id });

      if (pizza.imagePath) {
        try {
          await this.storage.delete(pizza.imagePath);
        } catch (err) {
          this.logger.error(
            `Image ${pizza.imagePath} of pizza ${id} could not be deleted, rolling back: ${(err as Error).message}`,
          );
          throw new InternalServerErrorException(
            'Pizza image could not be deleted; all changes have been rolled back',
          );
        }
      }
    });
    this.logger.log(`Pizza deleted: ${id}`);
  }
}
