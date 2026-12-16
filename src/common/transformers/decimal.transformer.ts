import { ValueTransformer } from 'typeorm';

/** PostgreSQL returns NUMERIC as string; expose it as a JS number. */
export const decimalTransformer: ValueTransformer = {
  to: (value?: number | null) => value,
  from: (value?: string | null) => (value === null || value === undefined ? value : Number(value)),
};
