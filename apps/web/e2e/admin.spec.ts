import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { admin, logIn, setCode, signUp, SLEEPY, submit } from './helpers.ts';

/** Fills the "Add test" form and waits until the test is listed. */
async function addTest(page: Page, input: string, expected: string, sample: boolean) {
  const form = page.getByRole('form', { name: 'Add test' });
  const before = await page.locator('li[data-testid^="test-"]').count();
  await form.getByLabel('Input').fill(input);
  await form.getByLabel('Expected output').fill(expected);
  await form.getByLabel('Sample test').setChecked(sample);
  await form.getByRole('button', { name: 'Add test' }).click();
  await expect(page.locator('li[data-testid^="test-"]')).toHaveCount(before + 1);
}

test('an admin publishes a problem, revises it and rejudges', async ({ page, browser }) => {
  const slug = `sum-${randomUUID().slice(0, 8)}`;
  const title = `Add ${slug}`;
  await logIn(page, admin());

  // Create the problem and write its first draft.
  await page.getByRole('link', { name: 'Admin' }).click();
  const create = page.getByRole('form', { name: 'New problem' });
  await create.getByLabel('Slug').fill(slug);
  await create.getByLabel('Title').fill(title);
  await create.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: slug })).toBeVisible();
  const problemUrl = page.url();
  await page.getByRole('link', { name: 'v1', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Version 1 · draft' })).toBeVisible();

  // A draft without a statement or tests cannot be published.
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByTestId('error-note')).toContainText('testCases');

  await page.getByLabel('Statement (Markdown)').fill('Print the **sum** of two numbers.');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByTestId('preview').locator('strong')).toHaveText('sum');
  await page.getByLabel('Time limit (ms)').fill('5000');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  await addTest(page, '1 2\n', '4\n', true);
  // Edit the sample in place.
  const sample = page.getByTestId('test-1');
  await sample.getByLabel('Expected output').fill('3\n');
  await sample.getByRole('button', { name: 'Save test 1' }).click();
  await expect(sample.getByRole('button', { name: 'Save test 1' })).toBeDisabled();
  await expect(sample.getByLabel('Expected output')).toHaveValue('3\n');

  // The hidden test's expected output is wrong on purpose.
  await addTest(page, '10 20\n', '31\n', false);
  await addTest(page, '7 7\n', '14\n', false);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Delete test 3' }).click();
  await expect(page.getByTestId('test-3')).toHaveCount(0);

  // Hidden tests show metadata only, never fields holding their data.
  const hidden = page.getByTestId('test-2');
  await expect(hidden).toContainText('6 bytes · SHA-256');
  await expect(hidden.locator('textarea, pre')).toHaveCount(0);

  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page).toHaveURL(problemUrl);
  await expect(page.getByTestId('versions')).toContainText('PUBLISHED (current)');

  // A user solves it correctly and is told it is wrong.
  const userContext = await browser.newContext();
  const user = await userContext.newPage();
  await signUp(user);
  await user.goto(`/problems/${slug}`);
  await setCode(user, SLEEPY);
  const submissionId = await submit(user);
  await expect(user.getByTestId('verdict')).toHaveText('WA');

  // Version 2 fixes the hidden test.
  await page.getByRole('button', { name: 'New draft version' }).click();
  await expect(page.getByRole('heading', { name: 'Version 2 · draft' })).toBeVisible();
  const replaced = page.getByTestId('test-2');
  await replaced.getByRole('button', { name: 'Replace test 2' }).click();
  await expect(replaced.getByLabel('Input')).toHaveValue('');
  await expect(replaced.getByLabel('Expected output')).toHaveValue('');
  const oldHash = await replaced.locator('dl').textContent();
  await replaced.getByLabel('Input').fill('10 20\n');
  await replaced.getByLabel('Expected output').fill('30\n');
  await replaced.getByRole('button', { name: 'Save replacement' }).click();
  await expect(replaced.locator('dl')).not.toHaveText(oldHash ?? '');
  await expect(replaced.locator('textarea')).toHaveCount(0);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page).toHaveURL(problemUrl);

  await page.getByRole('button', { name: 'Rejudge all submissions' }).click();
  await expect(page).toHaveURL(/rejudge=/);

  // The old verdict stays until the new run has finished, then changes in place.
  await user.goto(`/submissions/${submissionId}`);
  await expect(user.getByTestId('rejudging')).toBeVisible();
  await expect(user.getByTestId('verdict')).toHaveText('WA');
  await user.evaluate(() => Object.assign(window, { notReloaded: true }));
  await expect(user.getByTestId('verdict')).toHaveText('AC');
  await expect(user.getByTestId('rejudging')).toHaveCount(0);
  expect(await user.evaluate(() => 'notReloaded' in window)).toBe(true);

  await expect(page.getByTestId('rejudge-progress')).toHaveText('1 of 1 judged. Done.');
  await expect(page.getByRole('region', { name: 'Rejudge progress' })).toContainText('AC 1');

  // Unpublishing hides it, and making a version current brings it back.
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Unpublish' }).click();
  await expect(page.getByTestId('versions')).not.toContainText('(current)');
  expect((await user.goto(`/problems/${slug}`))?.status()).toBe(404);
  await page.getByRole('button', { name: 'Make current v2' }).click();
  await expect(page.getByTestId('versions')).toContainText('PUBLISHED (current)');
  expect((await user.goto(`/problems/${slug}`))?.status()).toBe(200);

  await page.getByRole('link', { name: 'System status' }).click();
  await expect(page.getByTestId('redis')).toHaveText('up');
  await expect(page.getByTestId('workers').locator('tbody tr')).toHaveCount(2);
  await expect(page.getByTestId('publishers').locator('li')).toHaveCount(1);
  await userContext.close();
});
