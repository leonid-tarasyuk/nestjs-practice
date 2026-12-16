import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsOptional } from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/pagination-query.dto';
import { OrderStatus } from '../order.enums';

export class OrdersQueryDto extends PaginationQueryDto {
  /** Filter by a single status. Cannot be combined with `current`. */
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  /** Only current orders (PENDING, CONFIRMED, DELIVERING). Cannot be combined with `status`. */
  @IsOptional()
  // Only "true"/"false" are converted; anything else stays a string and fails @IsBoolean.
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  current?: boolean;
}
