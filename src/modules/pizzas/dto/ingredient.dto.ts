import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class IngredientDto {
  /** @example "Mozzarella" */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;
}
