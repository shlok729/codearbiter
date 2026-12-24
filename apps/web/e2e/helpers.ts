import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import type { Admin } from './global-setup.ts';

export const PASSWORD = 'correct horse battery';

export const admin = (): Admin => JSON.parse(process.env['E2E_ADMIN'] ?? '') as Admin;
export const baseUrl = (): string => process.env['E2E_BASE_URL'] ?? '';

export function newAccount() {
  const username = `u${randomUUID().replaceAll('-', '').slice(0, 14)}`;
  return { username, email: `${username}@example.test`, password: PASSWORD };
}

/** A new signed-in user, made through the API. The browser shares the cookie. */
export async function signUp(page: Page) {
  const account = newAccount();
  await send(page.request, 'POST', '/auth/register', account);
  return account;
}

export async function logIn(page: Page, { email, password }: Admin): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
}

/** An API call with the context's cookies, as the web app would make it. */
export async function send<T>(
  request: APIRequestContext,
  method: 'POST' | 'PATCH' | 'GET',
  path: string,
  data?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  const response = await request.fetch(`/api/v1${path}`, {
    method,
    headers: { Origin: baseUrl(), ...headers },
    ...(data === undefined ? {} : { data }),
  });
  if (!response.ok()) throw new Error(`${method} ${path}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as T;
}

export interface TestData {
  isSample: boolean;
  input: string;
  expectedOutput: string;
}

/** A published problem made through the admin API, for tests that are not about authoring. */
export async function publishedProblem(
  request: APIRequestContext,
  tests: TestData[],
  statementMd = 'Do it.',
) {
  await send(request, 'POST', '/auth/login', {
    email: admin().email,
    password: admin().password,
  });
  const slug = `p-${randomUUID().slice(0, 18)}`;
  const problem = await send<{ id: string; versions: { id: string }[] }>(
    request,
    'POST',
    '/admin/problems',
    { slug, title: `Problem ${slug}` },
  );
  const versionId = problem.versions[0]?.id ?? '';
  await send(request, 'PATCH', `/admin/versions/${versionId}`, { statementMd });
  for (const test of tests) {
    await send(request, 'POST', `/admin/versions/${versionId}/test-cases`, test);
  }
  await send(request, 'POST', `/admin/versions/${versionId}/publish`);
  return { id: problem.id, slug, versionId };
}

export async function setCode(page: Page, code: string): Promise<void> {
  await page.locator('.monaco-editor .view-lines').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.evaluate((text) => navigator.clipboard.writeText(text), code);
  await page.keyboard.press('Control+V');
  // The draft is the editor's exact value.
  await expect.poll(() => drafts(page)).toContain(code);
}

export const drafts = (page: Page) =>
  page.evaluate(() =>
    Object.entries(window.localStorage)
      .filter(([key]) => key.startsWith('codearbiter:draft:'))
      .map(([, value]) => String(value)),
  );

/** Records every run status the page shows, however briefly. */
export async function recordStatuses(page: Page) {
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { seenStatuses: seen });
    new MutationObserver(() => {
      const status = document.querySelector('[data-testid="run-status"]')?.textContent;
      if (status && status !== seen.at(-1)) seen.push(status);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  return {
    seen: () => page.evaluate(() => (window as unknown as { seenStatuses: string[] }).seenStatuses),
    clear: () =>
      page.evaluate(() => {
        (window as unknown as { seenStatuses: string[] }).seenStatuses.length = 0;
      }),
  };
}

/** Submits what is in the editor and returns the new submission's ID. */
export async function submit(page: Page): Promise<string> {
  const reply = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/api/v1/submissions'),
  );
  await page.getByRole('button', { name: 'Submit' }).click();
  const { submissionId } = (await (await reply).json()) as { submissionId: string };
  await expect(page).toHaveURL(new RegExp(`submission=${submissionId}`));
  return submissionId;
}

// Programs for "read two integers, print their sum".
const program = (body: string) => `#include <cstdio>
#include <ctime>
#include <unistd.h>

int main() {
    long long a = 0, b = 0;
    if (std::scanf("%lld %lld", &a, &b) != 2) return 9;
    ${body}
}
`;

export const SUM = program('std::printf("%lld\\n", a + b);');
export const WRONG = program('std::printf("%lld\\n", a - b);');
/** Correct, but uses about 700 ms of CPU time in each test. */
export const SLOW = program(
  'while (std::clock() < CLOCKS_PER_SEC * 7 / 10) {}\n    std::printf("%lld\\n", a + b);',
);
/** Correct, but sleeps 2 s in each test, so that judging takes long enough to look at. */
export const SLEEPY = program('sleep(2);\n    std::printf("%lld\\n", a + b);');
export const BROKEN = 'int main() { return undefined_name; }\n';
