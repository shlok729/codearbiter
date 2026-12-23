import { z } from 'zod';
import { Timestamp, Uuid } from './common.ts';

export const UserRole = z.enum(['USER', 'ADMIN']);
export type UserRole = z.infer<typeof UserRole>;

export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const RegisterRequest = z.strictObject({
  username: z.string().regex(/^[A-Za-z0-9_-]{3,30}$/, 'use 3 to 30 letters, digits, _ or -'),
  email: Email,
  password: z.string().min(8).max(128),
});
export type RegisterRequest = z.infer<typeof RegisterRequest>;

export const LoginRequest = z.strictObject({
  email: Email,
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

export const User = z.strictObject({
  id: Uuid,
  username: z.string(),
  email: z.string(),
  role: UserRole,
  createdAt: Timestamp,
});
export type User = z.infer<typeof User>;

export const UserResponse = z.strictObject({ user: User });
export type UserResponse = z.infer<typeof UserResponse>;
