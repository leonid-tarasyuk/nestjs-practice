import { ValidateBy, ValidationOptions } from 'class-validator';

/** bcrypt hashes only the first 72 bytes of a password and silently ignores the rest. */
export const BCRYPT_MAX_BYTES = 72;

/**
 * Checks the UTF-8 byte length of a string (`@MaxLength` counts characters:
 * one Cyrillic letter is 2 bytes, an emoji is 4).
 */
export function MaxBytes(max: number, options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'maxBytes',
      constraints: [max],
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= max,
        defaultMessage: (args) => `${args?.property} must be at most ${max} bytes in UTF-8`,
      },
    },
    options,
  );
}
