import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Ingredient } from './entities/ingredient.entity';
import { Pizza } from './entities/pizza.entity';
import { IngredientsController } from './ingredients.controller';
import { IngredientsService } from './ingredients.service';
import { PizzasController } from './pizzas.controller';
import { PizzasService } from './pizzas.service';

@Module({
  imports: [TypeOrmModule.forFeature([Pizza, Ingredient])],
  controllers: [PizzasController, IngredientsController],
  providers: [PizzasService, IngredientsService],
  exports: [PizzasService],
})
export class PizzasModule {}
