import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { CreatePromoCodeDto } from './dto/create-promo-code.dto';
import { PromoCode } from './entities/promo-code.entity';

@Injectable()
export class PromoCodesService {
  private readonly logger = new Logger(PromoCodesService.name);

  constructor(@InjectRepository(PromoCode) private readonly promoCodes: Repository<PromoCode>) {}

  async create(dto: CreatePromoCodeDto): Promise<PromoCode> {
    if (dto.validTo <= dto.validFrom) {
      throw new BadRequestException('validTo must be later than validFrom');
    }
    if (await this.promoCodes.findOne({ where: { code: dto.code } })) {
      throw new ConflictException(`Promo code ${dto.code} already exists`);
    }
    const saved = await this.promoCodes.save(this.promoCodes.create(dto));
    this.logger.log(`Promo code created: ${saved.code} (${saved.discountPercent}%)`);
    return saved;
  }

  findAll(): Promise<PromoCode[]> {
    return this.promoCodes.find({ order: { createdAt: 'DESC' } });
  }

  /** Returns the code if it exists and `now` is within [validFrom, validTo]. */
  async getValidByCode(
    code: string,
    now: Date = new Date(),
    manager?: EntityManager,
  ): Promise<PromoCode> {
    const repo = manager ? manager.getRepository(PromoCode) : this.promoCodes;
    const promo = await repo.findOne({ where: { code: code.trim().toUpperCase() } });
    if (!promo) throw new NotFoundException('Promo code not found');
    if (now < promo.validFrom || now > promo.validTo) {
      throw new BadRequestException('Promo code is not valid at this time');
    }
    return promo;
  }
}
