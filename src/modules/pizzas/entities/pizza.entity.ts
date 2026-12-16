import { ApiHideProperty, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Exclude, Expose } from 'class-transformer';
import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  JoinTable,
  ManyToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { decimalTransformer } from '../../../common/transformers/decimal.transformer';
import { Ingredient } from './ingredient.entity';

@Entity('pizzas')
export class Pizza {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ApiProperty({ example: 'Margherita' })
  @Column({ length: 100 })
  name: string;

  @ApiProperty({ example: 'Classic tomato sauce, mozzarella and basil' })
  @Column({ type: 'text', default: '' })
  description: string;

  @ApiProperty({ example: 12.5 })
  @Column({ type: 'numeric', precision: 10, scale: 2, transformer: decimalTransformer })
  price: number;

  /** Path of the image file relative to the upload directory. */
  @ApiPropertyOptional({ type: String, nullable: true, example: 'pizzas/5f1c....webp' })
  @Column({ name: 'image_path', type: 'varchar', nullable: true })
  imagePath: string | null;

  @ApiProperty({ type: [Ingredient] })
  @ManyToMany(() => Ingredient, { eager: false })
  @JoinTable({
    name: 'pizza_ingredients',
    joinColumn: { name: 'pizza_id' },
    inverseJoinColumn: { name: 'ingredient_id' },
  })
  ingredients: Ingredient[];

  @ApiProperty()
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @ApiProperty()
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @Exclude()
  @ApiHideProperty()
  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamptz' })
  deletedAt: Date | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '/uploads/pizzas/5f1c....webp' })
  @Expose()
  get imageUrl(): string | null {
    return this.imagePath ? `/uploads/${this.imagePath}` : null;
  }
}
