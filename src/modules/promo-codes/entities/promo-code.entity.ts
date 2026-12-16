import { ApiProperty } from '@nestjs/swagger';
import { Check, Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('promo_codes')
@Check('CHK_promo_codes_discount', '"discount_percent" BETWEEN 1 AND 100')
@Check('CHK_promo_codes_period', '"valid_to" > "valid_from"')
export class PromoCode {
  @ApiProperty({ format: 'uuid' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ApiProperty({ example: 'WINTER20' })
  @Column({ length: 50, unique: true })
  code: string;

  @ApiProperty({ example: 20, description: 'Discount in percent (1-100)' })
  @Column({ name: 'discount_percent', type: 'int' })
  discountPercent: number;

  @ApiProperty()
  @Column({ name: 'valid_from', type: 'timestamptz' })
  validFrom: Date;

  @ApiProperty()
  @Column({ name: 'valid_to', type: 'timestamptz' })
  validTo: Date;

  @ApiProperty()
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
