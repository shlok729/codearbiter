// What server components read, as the signed-in browser. Never import this from
// a client component.
import { UserResponse, type User } from '@codearbiter/shared';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import type { z } from 'zod';
import { ApiRequestError, errorFrom } from './api';
import { apiUrl } from './api-url';

const SESSION_COOKIE = 'codearbiter_session';

export async function serverGet<Schema extends z.ZodType>(
  schema: Schema,
  path: string,
): Promise<z.output<Schema>> {
  const session = (await cookies()).get(SESSION_COOKIE)?.value;
  const response = await fetch(`${apiUrl()}/api/v1${path}`, {
    headers: session ? { cookie: `${SESSION_COOKIE}=${encodeURIComponent(session)}` } : {},
    cache: 'no-store',
  });
  if (!response.ok) throw await errorFrom(response);
  return schema.parse(await response.json());
}

/** A page for something that does not exist, or that this user may not see. */
export async function serverGetOrNotFound<Schema extends z.ZodType>(
  schema: Schema,
  path: string,
): Promise<z.output<Schema>> {
  try {
    return await serverGet(schema, path);
  } catch (error) {
    if (error instanceof ApiRequestError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
}

/** Read once per request, however many components ask. */
export const getUser = cache(async (): Promise<User | null> => {
  try {
    return (await serverGet(UserResponse, '/auth/me')).user;
  } catch (error) {
    if (error instanceof ApiRequestError && error.code === 'UNAUTHENTICATED') return null;
    throw error;
  }
});

// Every protected page calls its own guard: layouts are not run again on navigation.
export async function requireUser(path: string): Promise<User> {
  const user = await getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(path)}`);
  return user;
}

export async function requireAdmin(path: string): Promise<User> {
  const user = await requireUser(path);
  if (user.role !== 'ADMIN') notFound();
  return user;
}

/** `?cursor=` of a list page, ready to pass on. */
export function pageQuery(cursor: string | string[] | undefined): string {
  return typeof cursor === 'string' && cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
}
