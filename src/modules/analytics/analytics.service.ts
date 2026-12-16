import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OrderItem } from '../orders/entities/order-item.entity';
import { OrderStatus } from '../orders/order.enums';
import {
  HighValueCustomerDto,
  HighValueCustomersResponseDto,
  TopPizzaResponseDto,
} from './dto/analytics-response.dto';

export const MIN_ORDERS_FOR_AVERAGE = 3;

@Injectable()
export class AnalyticsService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Most ordered pizza (by quantity) among non-cancelled orders placed in `month` (YYYY-MM).
   * Month bounds are in UTC. Ties: more orders first, then the smallest pizza id (deterministic).
   */
  async topPizza(month: string): Promise<TopPizzaResponseDto> {
    const [year, mon] = month.split('-').map(Number);
    const from = new Date(Date.UTC(year, mon - 1, 1));
    const to = new Date(Date.UTC(year, mon, 1));

    const row = await this.dataSource
      .getRepository(OrderItem)
      .createQueryBuilder('oi')
      .innerJoin('oi.order', 'o')
      .select('oi.pizzaId', 'pizzaId')
      // Name from the newest snapshot, in case the pizza was renamed during the month.
      .addSelect('(ARRAY_AGG(oi.pizzaName ORDER BY o.createdAt DESC))[1]', 'pizzaName')
      .addSelect('SUM(oi.quantity)::int', 'totalQuantity')
      .addSelect('COUNT(DISTINCT o.id)::int', 'ordersCount')
      .where('o.createdAt >= :from AND o.createdAt < :to', { from, to })
      .andWhere('o.status <> :cancelled', { cancelled: OrderStatus.CANCELLED })
      .groupBy('oi.pizzaId')
      .orderBy('"totalQuantity"', 'DESC')
      .addOrderBy('"ordersCount"', 'DESC')
      .addOrderBy('oi.pizzaId', 'ASC')
      .limit(1)
      .getRawOne<{
        pizzaId: string;
        pizzaName: string;
        totalQuantity: number;
        ordersCount: number;
      }>();

    return { month, pizza: row ?? null };
  }

  /**
   * Users with at least 3 non-cancelled orders whose average order value is greater than or
   * equal to the average of ALL users' average order values (every user with at least one
   * non-cancelled order counts toward that overall average, as the task states).
   * Deleted accounts still count toward the overall average (their orders are real history),
   * but are not listed as customers.
   */
  async highValueCustomers(): Promise<HighValueCustomersResponseDto> {
    // One statement = one snapshot: the reported overallAverage is exactly the threshold applied.
    // LEFT JOIN keeps one row (with NULL customer columns) when nobody qualifies.
    // Deleted accounts count toward the average (real history) but are not listed.
    const rows: (HighValueCustomerDto & { overallAverage: number | null })[] =
      await this.dataSource.query(
        `
      WITH user_avg AS (
        SELECT o.user_id, COUNT(*)::int AS orders_count, AVG(o.total) AS avg_total
        FROM orders o
        WHERE o.status <> $1
        GROUP BY o.user_id
      ),
      overall AS (SELECT AVG(avg_total) AS overall_avg FROM user_avg),
      candidates AS (
        SELECT u.id, u.email, u.first_name, u.last_name, ua.orders_count, ua.avg_total
        FROM user_avg ua
        JOIN users u ON u.id = ua.user_id AND u.deleted_at IS NULL
        WHERE ua.orders_count >= $2
      )
      SELECT ROUND(ov.overall_avg, 2)::float AS "overallAverage",
             c.id                            AS "userId",
             c.email                         AS "email",
             c.first_name                    AS "firstName",
             c.last_name                     AS "lastName",
             c.orders_count                  AS "ordersCount",
             ROUND(c.avg_total, 2)::float    AS "avgOrderValue"
      FROM overall ov
      LEFT JOIN candidates c ON c.avg_total >= ov.overall_avg
      ORDER BY c.avg_total DESC, c.id
      `,
        [OrderStatus.CANCELLED, MIN_ORDERS_FOR_AVERAGE],
      );

    const overallAverage = rows[0]?.overallAverage ?? null;
    const customers: HighValueCustomerDto[] = rows
      .filter((row) => row.userId)
      .map((row) => ({
        userId: row.userId,
        email: row.email,
        firstName: row.firstName,
        lastName: row.lastName,
        ordersCount: row.ordersCount,
        avgOrderValue: row.avgOrderValue,
      }));
    return { overallAverage, customers };
  }
}
