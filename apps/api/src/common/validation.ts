import { ValidationPipe, type ValidationError } from '@nestjs/common';
import { type FieldErrors, validationFailed } from './errors';

// class-validator's own messages are written for developers ("name must be
// longer than or equal to 1 characters"). These are what a person sees.
const PLAIN: Record<string, string> = {
  whitelistValidation: 'This field is not recognised. Remove it and try again.',
  isUuid: 'This is not a valid id.',
  isEmail: 'Enter a valid email address.',
  isString: 'Enter text here.',
  isInt: 'Enter a whole number.',
  min: 'This number is too small.',
  max: 'This number is too large.',
  minLength: 'This is too short.',
  maxLength: 'This is too long.',
  isBoolean: 'This must be true or false.',
  isIn: 'This is not one of the allowed values.',
  isArray: 'This must be a list.',
  arrayMinSize: 'Add at least one.',
  arrayMaxSize: 'There are too many items in this list.',
  isIso8601: 'Enter a valid date.',
  nestedValidation: 'This is not in the expected form.',
};

function messageFor(error: ValidationError): string | null {
  const constraints = error.constraints;
  if (!constraints) return null;
  const keys = Object.keys(constraints);
  if (keys.includes('whitelistValidation')) return PLAIN.whitelistValidation ?? null;
  if (error.value === undefined || error.value === null || error.value === '') return 'This field is required.';
  // `matches` rules carry a message written for people; prefer it.
  if (constraints.matches) return constraints.matches;
  for (const key of keys) {
    const plain = PLAIN[key];
    if (plain) return plain;
  }
  const first = constraints[keys[0] ?? ''] ?? 'This value is not valid.';
  return first.charAt(0).toUpperCase() + first.slice(1) + (first.endsWith('.') ? '' : '.');
}

export function flattenValidationErrors(errors: ValidationError[], prefix = '', out: FieldErrors = {}): FieldErrors {
  for (const error of errors) {
    const path = prefix ? `${prefix}.${error.property}` : error.property;
    const message = messageFor(error);
    if (message && !(path in out)) out[path] = message;
    if (error.children?.length) flattenValidationErrors(error.children, path, out);
  }
  return out;
}

/**
 * Strict on purpose: unknown properties are an error rather than silently
 * dropped, so a typo in a field name cannot look like success.
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
    stopAtFirstError: false,
    exceptionFactory: (errors) => validationFailed(flattenValidationErrors(errors)),
  });
}
