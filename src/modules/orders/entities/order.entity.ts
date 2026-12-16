import { ApiHideProperty, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { decimalTransformer } from '../../../common/transformers/decimal.transformer';
import { PromoCode } from '../../promo-codes/entities/promo-code.entity';
import { User } from '../../users/entities/user.entity';
import { DeliveryMethod, OrderStatus, PaymentMethod } from '../order.enums';
import { OrderItem } from './order-item.entity';

const money = {
  type: 'numeric' as const,
  precision: 10,
  scale: 2,
  transformer: decimalTransformer,
};

@Entity('orders')
@Index('IDX_orders_user_id', ['userId'])
@Index('IDX_orders_created_at', ['createdAt'])
export class Order {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ApiProperty({ format: 'uuid' })
  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  // Users are soft-deleted, so the FK always stays valid.
  @ApiHideProperty()
  @ManyToOne(() => User, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @ApiProperty({ enum: OrderStatus })
  @Column({ type: 'enum', enum: OrderStatus, default: OrderStatus.PENDING })
  status: OrderStatus;

  @ApiProperty({ example: 'Minsk, Nezavisimosti 1, apt. 5' })
  @Column({ length: 255 })
  address: string;

  @ApiProperty({ enum: DeliveryMethod })
  @Column({ name: 'delivery_method', type: 'enum', enum: DeliveryMethod })
  deliveryMethod: DeliveryMethod;

  @ApiProperty({ enum: PaymentMethod })
  @Column({ name: 'payment_method', type: 'enum', enum: PaymentMethod })
  paymentMethod: PaymentMethod;

  @ApiProperty({ example: 'Please call before arriving' })
  @Column({ type: 'text', default: '' })
  comment: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @Column({ name: 'promo_code_id', type: 'uuid', nullable: true })
  promoCodeId: string | null;

  @ApiHideProperty()
  @ManyToOne(() => PromoCode, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'promo_code_id' })
  promoCode: PromoCode | null;

  @ApiProperty({ example: 25 })
  @Column({ ...money })
  subtotal: number;

  @ApiProperty({ example: 5 })
  @Column({ ...money, default: 0 })
  discount: number;

  @ApiProperty({ example: 20 })
  @Column({ ...money })
  total: number;

  @ApiProperty({ type: [OrderItem] })
  @OneToMany(() => OrderItem, (item) => item.order, { cascade: ['insert'] })
  items: OrderItem[];

  @ApiProperty()
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @ApiProperty()
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
