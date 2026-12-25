import { expect, test } from '@playwright/test';
import {
  BROKEN,
  drafts,
  logIn,
  newAccount,
  recordStatuses,
  send,
  setCode,
  signUp,
  SLOW,
  submit,
  SUM,
  WRONG,
} from './helpers.ts';

test('a new user registers, solves a problem and watches it being judged', async ({ page }) => {
  const statuses = await recordStatuses(page);
  const account = newAccount();

  await page.goto('/register');
  await page.getByLabel('Username').fill(account.username);
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByTestId('username')).toHaveText(account.username);
  await expect(page.getByRole('link', { name: 'Admin' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible();
  await logIn(page, account);

  await page.goto('/problems');
  await page.getByRole('link', { name: 'Sum of Two Integers' }).click();
  await expect(page.getByRole('heading', { name: 'Sum of Two Integers' })).toBeVisible();
  await expect(page.getByText('Time limit 1000 ms · Memory limit 256 MB')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sample 2' })).toBeVisible();
  for (const name of ['C++20', 'Java', 'Python']) {
    await expect(page.getByRole('option', { name, exact: true })).toBeEnabled();
  }
  await page.evaluate(() => Object.assign(window, { notReloaded: true }));

  // Accepted.
  await setCode(page, SUM);
  const accepted = await submit(page);
  await expect(page.getByTestId('verdict')).toHaveText('AC');
  expect(await statuses.seen()).toEqual(['QUEUED', 'COMPILING', 'JUDGING', 'COMPLETED']);
  await expect(page.getByTestId('time')).toHaveText(/^\d+ ms$/);
  await expect(page.getByTestId('memory')).toHaveText(/^[\d.]+ MiB$/);
  const rows = page.getByTestId('tests').locator('tbody tr');
  await expect(rows).toHaveCount(5);
  await expect(rows.filter({ hasText: 'Hidden' })).toHaveCount(3);

  // Wrong answer: the first test fails and the rest are skipped.
  await setCode(page, WRONG);
  await submit(page);
  await expect(page.getByTestId('verdict')).toHaveText('WA');
  await expect(rows.filter({ hasText: 'SKIPPED' })).toHaveCount(4);

  // Compile error.
  await setCode(page, BROKEN);
  await submit(page);
  await expect(page.getByTestId('verdict')).toHaveText('CE');
  await expect(page.getByTestId('compile-output')).toContainText('undefined_name');

  expect(await page.evaluate(() => 'notReloaded' in window)).toBe(true);

  // The draft comes back after a reload.
  await page.reload();
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('undefined_name');
  expect(await drafts(page)).toContain(BROKEN);

  // History, newest first, with the exact source.
  await page.getByRole('link', { name: 'Submissions', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await expect(page.locator('tbody tr').first()).toContainText('CE');
  await page.locator(`tr[data-submission="${accepted}"] a`).click();
  await expect(page.getByTestId('verdict')).toHaveText('AC');
  expect(await page.getByTestId('source').textContent()).toBe(SUM);
});

for (const { name, sum, broken, keyword } of [
  {
    name: 'Java',
    keyword: 'class',
    sum: `import java.util.Scanner;

public class Main {
    public static void main(String[] args) {
        Scanner in = new Scanner(System.in);
        System.out.println(in.nextLong() + in.nextLong());
    }
}
`,
    broken: 'class Main { int undefined_name = ; }\n',
  },
  {
    name: 'Python',
    keyword: 'def',
    sum: `def main():
    a, b = map(int, input().split())
    print(a + b)

main()
`,
    broken: 'undefined_name = = 1\n',
  },
]) {
  test(`a ${name} solution is highlighted, judged and shown again`, async ({ page }) => {
    await signUp(page);
    await page.goto('/problems/sum-of-two');
    await setCode(page, SUM);
    await page.getByLabel('Language').selectOption({ label: name });
    // Each language has its own draft: this one has none, so it starts from its template.
    await expect(page.locator('.monaco-editor .view-lines')).toContainText('Read from standard input');
    await expect(page.locator('.monaco-editor .view-lines')).not.toContainText('scanf');
    await setCode(page, sum);
    // A highlighted keyword is a span of its own, in another colour than plain text.
    const token = page.locator('.monaco-editor .view-lines span[class^="mtk"]', {
      hasText: new RegExp(`^\\s*${keyword}\\s*$`),
    });
    await expect(token.first()).toBeVisible();
    await expect(token.first()).not.toHaveClass('mtk1');

    const accepted = await submit(page);
    await expect(page.getByTestId('verdict')).toHaveText('AC');
    await setCode(page, broken);
    await submit(page);
    await expect(page.getByTestId('verdict')).toHaveText('CE');
    await expect(page.getByTestId('compile-output')).toContainText('undefined_name');

    await page.getByLabel('Language').selectOption({ label: 'C++20' });
    await expect(page.locator('.monaco-editor .view-lines')).toContainText('scanf');

    await page.goto(`/submissions/${accepted}`);
    await expect(page.getByText(name).first()).toBeVisible();
    await expect(page.locator('body')).toContainText(keyword);
  });
}

test('reloading while a submission is judged restores it', async ({ page }) => {
  await signUp(page);
  await page.goto('/problems/sum-of-two');
  await setCode(page, SLOW);
  const id = await submit(page);
  await expect(page.getByTestId('run-status')).toHaveText('JUDGING');

  await page.reload();
  await expect(page).toHaveURL(new RegExp(`submission=${id}`));
  // Still under way: the reload did not wait for the result.
  await expect(page.getByTestId('run-status')).toHaveText('JUDGING');
  await expect(page.getByTestId('verdict')).toHaveText('AC');
});

test('a double click or a lost reply creates one submission', async ({ page }) => {
  await signUp(page);
  await page.goto('/problems/sum-of-two');
  await setCode(page, BROKEN);
  const keys: string[] = [];
  page.on('request', (request) => {
    const key = request.headers()['idempotency-key'];
    if (key) keys.push(key);
  });

  // The API stores the submission, but the reply never reaches the page.
  await page.route('**/api/v1/submissions', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  const button = page.getByRole('button', { name: 'Submit' });
  await button.click();
  await expect(page.getByTestId('error-note')).toContainText('could not be reached');

  // Two clicks before the page can disable the button.
  await button.evaluate((element: HTMLButtonElement) => {
    element.click();
    element.click();
  });
  await expect(page.getByTestId('verdict')).toHaveText('CE');
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  const history = await send<{ items: unknown[] }>(page.request, 'GET', '/me/submissions');
  expect(history.items).toHaveLength(1);
});

test('lists are paged by cursor', async ({ page }) => {
  await signUp(page);
  const rows = page.locator('tbody tr');

  await page.goto('/problems');
  await expect(rows).toHaveCount(20);
  const first = await rows.first().textContent();
  await page.getByRole('link', { name: 'Next page' }).click();
  await expect(page).toHaveURL(/cursor=/);
  await expect(page.getByRole('link', { name: 'First page' })).toBeVisible();
  await expect(rows.first()).not.toHaveText(first ?? '');

  const { items } = await send<{ items: { id: string; slug: string }[] }>(page.request, 'GET', '/problems?limit=100');
  const problem = items.find((one) => one.slug === 'sum-of-two');
  for (let count = 0; count < 21; count += 1) {
    await send(
      page.request,
      'POST',
      '/submissions',
      { problemId: problem?.id, language: 'CPP20', sourceCode: `#error ${count}\n` },
      { 'Idempotency-Key': `page-${count}` },
    );
  }
  await page.goto('/submissions');
  await expect(rows).toHaveCount(20);
  await page.getByRole('link', { name: 'Next page' }).click();
  await expect(rows).toHaveCount(1);
});
