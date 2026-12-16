import { ApiProperty } from '@nestjs/swagger';

export class TopPizzaDto {
  @ApiProperty({ format: 'uuid' }) pizzaId: string;
  @ApiProperty({ example: 'Margherita' }) pizzaName: string;
  @ApiProperty({ example: 42, description: 'Total pizzas ordered in the month' })
  totalQuantity: number;
  @ApiProperty({ example: 17, description: 'Number of orders containing the pizza' })
  ordersCount: number;
}

export class TopPizzaResponseDto {
  @ApiProperty({ example: '2026-12' }) month: string;
  @ApiProperty({ type: TopPizzaDto, nullable: true, description: 'null if no orders in month' })
  pizza: TopPizzaDto | null;
}

export class HighValueCustomerDto {
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty() email: string;
  @ApiProperty() firstName: string;
  @ApiProperty() lastName: string;
  @ApiProperty({ example: 5 }) ordersCount: number;
  @ApiProperty({ example: 41.3 }) avgOrderValue: number;
}

export class HighValueCustomersResponseDto {
  @ApiProperty({
    example: 30.12,
    nullable: true,
    description:
      'Average of per-user average order values over all users with at least one ' +
      'non-cancelled order; null when there are no orders',
  })
  overallAverage: number | null;
  @ApiProperty({ type: [HighValueCustomerDto] }) customers: HighValueCustomerDto[];
}
