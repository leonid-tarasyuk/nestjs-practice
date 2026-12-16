import { BadRequestException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PromoCode } from './entities/promo-code.entity';
import { PromoCodesService } from './promo-codes.service';

const promo = {
  id: 'p1',
  code: 'WINTER15',
  discountPercent: 15,
  validFrom: new Date('2026-12-01T00:00:00Z'),
  validTo: new Date('2026-12-31T23:59:59Z'),
} as PromoCode;

describe('PromoCodesService.getValidByCode', () => {
  let repo: { findOne: ReturnType<typeof vi.fn> };
  let service: PromoCodesService;

  beforeEach(() => {
    repo = { findOne: vi.fn().mockResolvedValue(promo) };
    service = new PromoCodesService(repo as never);
  });

  it('returns the promo code inside its validity period', async () => {
    await expect(
      service.getValidByCode('WINTER15', new Date('2026-12-15T12:00:00Z')),
    ).resolves.toBe(promo);
  });

  it('looks the code up case-insensitively', async () => {
    await service.getValidByCode(' winter15 ', new Date('2026-12-15T12:00:00Z'));
    expect(repo.findOne).toHaveBeenCalledWith({ where: { code: 'WINTER15' } });
  });

  it('accepts the code exactly at validTo', async () => {
    await expect(service.getValidByCode('WINTER15', promo.validTo)).resolves.toBe(promo);
  });

  it('rejects an expired code with 400', async () => {
    await expect(
      service.getValidByCode('WINTER15', new Date('2027-01-01T00:00:00Z')),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a code that is not valid yet with 400', async () => {
    await expect(
      service.getValidByCode('WINTER15', new Date('2026-11-30T23:59:59Z')),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an unknown code with 404', async () => {
    repo.findOne.mockResolvedValue(null);
    await expect(service.getValidByCode('NOPE', new Date())).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
