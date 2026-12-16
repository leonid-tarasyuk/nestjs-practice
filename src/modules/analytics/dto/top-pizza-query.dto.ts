import { Matches } from 'class-validator';

export class TopPizzaQueryDto {
  /**
   * Month in YYYY-MM format, UTC bounds; years 1970-9999 (Date.UTC would read 0000-0099 as
   * 1900-1999). @example "2026-12"
   */
  @Matches(/^(19[7-9]\d|[2-9]\d{3})-(0[1-9]|1[0-2])$/, {
    message: 'month must be in YYYY-MM format (year 1970-9999)',
  })
  month: string;
}
