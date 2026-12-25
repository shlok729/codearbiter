// The problem workspace and what surrounds it. No problem is published here: the
// first page of the list must still hold the starter problems for other specs.
import { expect, test, type Page } from '@playwright/test';
import { BROKEN, drafts, setCode, signUp, submit, SUM, WRONG } from './helpers.ts';

const editorText = (page: Page) => page.locator('.monaco-editor .view-lines');
const tab = (page: Page, name: string) => page.getByRole('tab', { name });
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test('a new editor holds a template, which can be restored, and samples can be copied', async ({
  page,
}) => {
  await page.goto('/problems/sum-of-two');
  await expect(editorText(page)).toContainText('using namespace std;');
  // Nothing has been written, so nothing is stored.
  expect(await drafts(page)).toEqual([]);
  const reset = page.getByRole('button', { name: 'Reset to template' });
  await expect(reset).toBeDisabled();

  await setCode(page, SUM);
  page.once('dialog', (dialog) => void dialog.dismiss());
  await reset.click();
  await expect(editorText(page)).toContainText('scanf');
  page.once('dialog', (dialog) => void dialog.accept());
  await reset.click();
  await expect(editorText(page)).not.toContainText('scanf');
  await expect(editorText(page)).toContainText('using namespace std;');
  expect(await drafts(page)).toEqual([]);

  await page.getByRole('button', { name: 'Copy sample 2 input' }).click();
  await expect(page.getByText('Copied')).toBeVisible();
  expect(await clipboard(page)).toBe('-5 5\n');
  await expect(page.getByText('Copied')).toHaveCount(0);
  await page.getByRole('button', { name: 'Copy sample 1 expected output' }).click();
  expect(await clipboard(page)).toBe('3\n');

  // The language is remembered, with its own template.
  await page.getByLabel('Language').selectOption({ label: 'Python' });
  await expect(editorText(page)).toContainText('def main():');
  await page.reload();
  await expect(page.getByLabel('Language')).toHaveValue('PYTHON');
  await expect(editorText(page)).toContainText('def main():');
});

test('Ctrl+Enter submits, the right tab opens, and the badge follows', async ({ page }) => {
  await signUp(page);
  await page.goto('/problems/sum-of-two');
  const badge = page.getByTestId('problem-status');
  await expect(editorText(page)).toContainText('using namespace std;');
  await expect(badge).toHaveCount(0);
  await page.evaluate(() => Object.assign(window, { notReloaded: true }));

  // A compile error opens the compiler output by itself.
  await setCode(page, BROKEN);
  const posted = page.waitForRequest((request) => request.method() === 'POST');
  await page.keyboard.press('Control+Enter');
  // The editor did not also take the key as a new line.
  expect((await posted).postDataJSON()).toMatchObject({ sourceCode: BROKEN });
  await expect(page.getByTestId('verdict')).toHaveText('CE');
  await expect(tab(page, 'Compiler Output')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('compile-output')).toBeVisible();
  await expect(badge).toHaveAttribute('data-status', 'ATTEMPTED');

  // A tab chosen by hand stays until there is another result.
  await tab(page, 'Verdict & Tests').click();
  await expect(page.getByTestId('compile-output')).toBeHidden();
  // Nothing ran: every test of a program that does not compile is skipped.
  await expect(page.getByTestId('tests').locator('tbody tr', { hasText: 'SKIPPED' })).toHaveCount(5);

  await setCode(page, SUM);
  await submit(page);
  await expect(page.getByTestId('verdict')).toHaveText('AC');
  await expect(tab(page, 'Verdict & Tests')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('tests')).toBeVisible();
  await expect(badge).toHaveAttribute('data-status', 'SOLVED');
  // Solved stays solved.
  await setCode(page, WRONG);
  await submit(page);
  await expect(page.getByTestId('verdict')).toHaveText('WA');
  await expect(badge).toHaveAttribute('data-status', 'SOLVED');
  expect(await page.evaluate(() => 'notReloaded' in window)).toBe(true);

  await page.getByRole('link', { name: 'Problems' }).click();
  const row = page.locator('tbody tr', { hasText: 'Sum of Two Integers' });
  await expect(row.getByTestId('problem-status')).toHaveAttribute('data-status', 'SOLVED');
  await expect(page.getByTestId('problem-status')).toHaveCount(1);
});

test('submissions can be filtered, and opened in the editor again', async ({ page }) => {
  await signUp(page);
  await page.goto('/problems/sum-of-two');
  await setCode(page, BROKEN);
  const broken = await submit(page);
  await expect(page.getByTestId('verdict')).toHaveText('CE');
  await page.getByLabel('Language').selectOption({ label: 'Python' });
  await setCode(page, 'print(sum(map(int, input().split())))\n');
  await submit(page);
  await expect(page.getByTestId('verdict')).toHaveText('AC');

  const rows = page.locator('tbody tr');
  await page.getByRole('link', { name: 'Submissions', exact: true }).click();
  await expect(rows).toHaveCount(2);
  await page.getByLabel('Verdict').selectOption('CE');
  await expect(page).toHaveURL(/\/submissions\?verdict=CE$/);
  await expect(rows).toHaveCount(1);
  await page.getByLabel('Language').selectOption({ label: 'Python' });
  await expect(page.getByText('No submissions match these filters.')).toBeVisible();
  await page.getByRole('link', { name: 'Clear filters' }).click();
  await expect(rows).toHaveCount(2);
  await expect(page.getByLabel('Verdict')).toHaveValue('');

  // The C++ draft is changed afterwards, so putting the old code back asks first.
  await page.goto('/problems/sum-of-two');
  await page.getByLabel('Language').selectOption({ label: 'C++20' });
  await setCode(page, SUM);
  await page.getByLabel('Language').selectOption({ label: 'Python' });

  await page.goto(`/submissions/${broken}`);
  const open = page.getByRole('button', { name: 'Open in editor' });
  page.once('dialog', (dialog) => void dialog.dismiss());
  await open.click();
  await expect(page).toHaveURL(`/submissions/${broken}`);
  expect(await drafts(page)).toContain(SUM);

  page.once('dialog', (dialog) => void dialog.accept());
  await open.click();
  await expect(page).toHaveURL(`/problems/sum-of-two?submission=${broken}`);
  await expect(page.getByLabel('Language')).toHaveValue('CPP20');
  await expect(editorText(page)).toContainText('undefined_name');
  await expect(page.getByTestId('verdict')).toHaveText('CE');
});

test('the panes resize by pointer and keyboard, and stack on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/problems/sum-of-two');
  await expect(page.locator('.monaco-editor')).toBeVisible();
  const statement = page.locator('article');
  const editor = page.locator('.monaco-editor');
  const width = async () => (await statement.boundingBox())?.width ?? 0;
  const height = async () => (await editor.boundingBox())?.height ?? 0;
  const overflow = () =>
    page.evaluate(() => ({
      x: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      y: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    }));
  expect(await overflow()).toEqual({ x: 0, y: 0 });

  const columns = page.getByRole('separator', { name: 'Resize the statement and the editor' });
  const start = await width();
  const box = await columns.boundingBox();
  if (!box) throw new Error('no handle');
  await page.mouse.move(box.x + 3, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 203, box.y + 100, { steps: 5 });
  await page.mouse.up();
  await expect.poll(width).toBeGreaterThan(start + 180);
  // Neither side can be dragged away.
  await columns.press('Home');
  await expect.poll(width).toBeGreaterThanOrEqual(319);
  await expect.poll(width).toBeLessThan(330);
  await columns.press('End');
  await expect.poll(width).toBeLessThanOrEqual(1280 - 420);
  await columns.dblclick();
  await expect.poll(width).toBeCloseTo(start, 0);
  expect(await overflow()).toEqual({ x: 0, y: 0 });

  const rows = page.getByRole('separator', { name: 'Resize the editor and the result' });
  const tall = await height();
  await rows.press('ArrowUp');
  await expect.poll(height).toBeLessThan(tall);
  await rows.press('End');
  await expect.poll(height).toBeGreaterThan(tall);
  // The result keeps room for its tabs.
  await expect(tab(page, 'Compiler Output')).toBeInViewport();

  await page.setViewportSize({ width: 390, height: 800 });
  await expect(columns).toBeHidden();
  await expect.poll(width).toBeGreaterThan(380);
  const below = await editor.boundingBox();
  const above = await statement.boundingBox();
  expect(below?.y ?? 0).toBeGreaterThan((above?.y ?? 0) + (above?.height ?? 0));
  expect((await overflow()).x).toBe(0);
});
