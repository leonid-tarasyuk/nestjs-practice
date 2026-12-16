import { ApiHideProperty, ApiProperty } from '@nestjs/swagger';
import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Pizza } from '../../pizzas/entities/pizza.entity';
import { User } from '../../users/entities/user.entity';

@Entity('cart_items')
@Unique('UQ_cart_items_user_pizza', ['userId', 'pizzaId'])
@Check('CHK_cart_items_quantity', '"quantity" > 0')
export class CartItem {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ApiProperty({ format: 'uuid' })
  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @ApiHideProperty()
  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @ApiProperty({ format: 'uuid' })
  @Column({ name: 'pizza_id', type: 'uuid' })
  pizzaId: string;

  @ApiProperty({ type: () => Pizza })
  @ManyToOne(() => Pizza, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'pizza_id' })
  pizza: Pizza;

  @ApiProperty({ example: 2 })
  @Column({ type: 'int' })
  quantity: number;

  @ApiProperty()
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
