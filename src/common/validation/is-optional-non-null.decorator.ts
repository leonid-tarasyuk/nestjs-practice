import { ValidateIf } from 'class-validator';

/**
 * Like @IsOptional(), but only an omitted (undefined) value skips validation.
 * An explicit null is validated and rejected, because the columns are NOT NULL.
 */
export const IsOptionalNonNull = () => ValidateIf((_object, value) => value !== undefined);
