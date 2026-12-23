import { z } from 'zod';

/** Error codes and their HTTP status, from docs/api-contract.md. */
export const ERROR_STATUS = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  FORBIDDEN: 403,
  ORIGIN_REJECTED: 403,
  REGISTRATION_DISABLED: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  VERSION_IMMUTABLE: 409,
  DRAFT_EXISTS: 409,
  PAYLOAD_TOO_LARGE: 413,
  IDEMPOTENCY_KEY_REUSED: 422,
  LANGUAGE_NOT_AVAILABLE: 422,
  VERSION_NOT_PUBLISHABLE: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
} as const;

export const ErrorCode = z.enum(Object.keys(ERROR_STATUS) as (keyof typeof ERROR_STATUS)[]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ErrorDetail = z.strictObject({ path: z.string(), message: z.string() });
export type ErrorDetail = z.infer<typeof ErrorDetail>;

export const ApiError = z.strictObject({
  error: z.strictObject({
    code: ErrorCode,
    message: z.string(),
    details: z.array(ErrorDetail),
    requestId: z.string(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;

export const Uuid = z.uuid();
export const Timestamp = z.iso.datetime();

/** Text that is valid Unicode. A lone surrogate cannot be stored as UTF-8 unchanged. */
export const UnicodeText = z
  .string()
  .refine((value) => !/\p{Surrogate}/u.test(value), 'must be well-formed Unicode');

/** Text for a PostgreSQL `text` column, which also cannot hold NUL. */
export const StoredText = UnicodeText.refine(
  (value) => !value.includes('\0'),
  'must not contain NUL characters',
);

export const PageQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(200).optional(),
});
export type PageQuery = z.infer<typeof PageQuery>;

export function page<Item extends z.ZodType>(item: Item) {
  return z.strictObject({ items: z.array(item), nextCursor: z.string().nullable() });
}
