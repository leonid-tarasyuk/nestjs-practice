import { Type } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';

export class PaginationMeta {
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
  @ApiProperty() total: number;
  @ApiProperty() totalPages: number;
}

export interface Paginated<T> {
  items: T[];
  meta: PaginationMeta;
}

export function paginate<T>(items: T[], total: number, page: number, limit: number): Paginated<T> {
  return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

/** Builds a Swagger schema class for a paginated response of `item`. */
export function PaginatedDto<T>(item: Type<T>) {
  class PaginatedResponse {
    @ApiProperty({ type: [item] }) items: T[];
    @ApiProperty({ type: PaginationMeta }) meta: PaginationMeta;
  }
  Object.defineProperty(PaginatedResponse, 'name', { value: `Paginated${item.name}` });
  return PaginatedResponse;
}
