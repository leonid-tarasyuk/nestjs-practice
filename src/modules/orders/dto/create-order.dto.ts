import { IsEnum, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { DeliveryMethod, PaymentMethod } from '../order.enums';

export class CreateOrderDto {
  /** @example "Minsk, Nezavisimosti 1, apt. 5" */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  address: string;

  @IsEnum(DeliveryMethod)
  deliveryMethod: DeliveryMethod;

  @IsEnum(PaymentMethod)
  paymentMethod: PaymentMethod;

  /** Required by the task; send an empty string if there is nothing to add. @example "Please call before arriving" */
  @IsString()
  @MaxLength(1000)
  comment: string;

  /** @example "WINTER15" */
  @IsOptional()
  @IsString()
  @MaxLength(50)
  promoCode?: string;
}
