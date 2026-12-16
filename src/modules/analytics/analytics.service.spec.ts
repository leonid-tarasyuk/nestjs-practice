import { describe, expect, it, vi } from 'vitest';
import { AnalyticsService } from './analytics.service';

describe('AnalyticsService.highValueCustomers', () => {
  const customer = {
    userId: 'u1',
    email: 'a@b.c',
    firstName: 'A',
    lastName: 'B',
    ordersCount: 3,
    avgOrderValue: 40,
  };

  // One statement = one snapshot: the reported average is exactly the threshold that was applied.
  it('computes the overall average and the customers in a single query', async () => {
    const query = vi.fn().mockResolvedValue([{ overallAverage: 30, ...customer }]);
    const service = new AnalyticsService({ query } as never);

    const result = await service.highValueCustomers();

    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toMatch(/ORDER BY .*avg_total DESC, c\.id/s);
    expect(result).toEqual({ overallAverage: 30, customers: [customer] });
  });

  it('returns the average and no customers when nobody qualifies', async () => {
    const empty = {
      overallAverage: 30,
      userId: null,
      email: null,
      firstName: null,
      lastName: null,
      ordersCount: null,
      avgOrderValue: null,
    };
    const service = new AnalyticsService({ query: vi.fn().mockResolvedValue([empty]) } as never);

    expect(await service.highValueCustomers()).toEqual({ overallAverage: 30, customers: [] });
  });

  it('returns null and no customers when there are no orders at all', async () => {
    const empty = { overallAverage: null, userId: null };
    const service = new AnalyticsService({ query: vi.fn().mockResolvedValue([empty]) } as never);

    expect(await service.highValueCustomers()).toEqual({ overallAverage: null, customers: [] });
  });
});
