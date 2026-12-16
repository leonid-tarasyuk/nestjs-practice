import { ApiHideProperty, ApiProperty } from '@nestjs/swagger';
import { Column, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { decimalTransformer } from '../../../common/transformers/decimal.transformer';
import { Pizza } from '../../pizzas/entities/pizza.entity';
import type { Order } from './order.entity';

@Entity('order_items')
export class OrderItem {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

  @ApiHideProperty()
  @ManyToOne('Order', 'items', { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'order_id' })
  order: Order;

  @ApiProperty({ format: 'uuid' })
  @Column({ name: 'pizza_id', type: 'uuid' })
  pizzaId: string;

  // Pizzas are soft-deleted, so the FK always stays valid.
  @ApiHideProperty()
  @ManyToOne(() => Pizza, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'pizza_id' })
  pizza: Pizza;

  /** Snapshot of the pizza name at the moment of ordering. */
  @ApiProperty({ example: 'Margherita' })
  @Column({ name: 'pizza_name', length: 100 })
  pizzaName: string;

  /** Snapshot of the pizza price at the moment of ordering. */
  @ApiProperty({ example: 12.5 })
  @Column({
    name: 'unit_price',
    type: 'numeric',
    precision: 10,
    scale: 2,
    transformer: decimalTransformer,
  })
  unitPrice: number;

  @ApiProperty({ example: 2 })
  @Column({ type: 'int' })
  quantity: number;
}
