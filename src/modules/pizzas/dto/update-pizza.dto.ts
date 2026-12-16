import { PartialType } from '@nestjs/swagger';
import { CreatePizzaDto } from './create-pizza.dto';

/** Any subset of fields; `ingredientIds` replaces the whole ingredient list. */
// skipNullProperties: false -> an explicit null is validated (and rejected) instead of skipped.
export class UpdatePizzaDto extends PartialType(CreatePizzaDto, { skipNullProperties: false }) {}
