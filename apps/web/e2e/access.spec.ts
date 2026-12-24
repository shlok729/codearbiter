import { expect, test } from '@playwright/test';
import { admin, BROKEN, logIn, publishedProblem, send, setCode, signUp, submit } from './helpers.ts';

const ADMIN_PAGES = ['/admin', '/admin/problems', '/admin/status'];
const ANY_ID = '00000000-0000-4000-8000-000000000000';

test('visitors are sent to log in, and cannot use the admin API', async ({ page }) => {
  for (const path of ['/submissions', ...ADMIN_PAGES]) {
    await page.goto(path);
    await expect(page, path).toHaveURL(`/login?next=${encodeURIComponent(path)}`);
  }
  expect((await page.request.get('/api/v1/admin/problems')).status()).toBe(401);

  await page.goto('/problems/sum-of-two');
  await expect(page.locator('.monaco-editor')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Log in to submit' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit' })).toHaveCount(0);
});

test('users cannot reach admin pages or other users', async ({ page, browser, request }) => {
  const problem = await publishedProblem(request, [{ isSample: true, input: '1\n', expectedOutput: '1\n' }]);
  await signUp(page);

  for (const path of [...ADMIN_PAGES, `/admin/problems/${problem.id}`, `/admin/versions/${problem.versionId}`]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Admin' })).toHaveCount(0);
  }
  expect((await page.request.get('/api/v1/admin/problems')).status()).toBe(403);

  await page.goto('/problems/sum-of-two');
  await setCode(page, BROKEN);
  const id = await submit(page);

  const other = await (await browser.newContext()).newPage();
  await signUp(other);
  expect((await other.goto(`/submissions/${id}`))?.status()).toBe(404);
  expect((await other.goto(`/submissions/${ANY_ID}`))?.status()).toBe(404);
  await other.goto(`/problems/sum-of-two?submission=${id}`);
  await expect(other.getByText('Not found')).toBeVisible();
  await other.context().close();
});

test('a statement cannot run scripts or load anything from elsewhere', async ({ page, request }) => {
  const statement = [
    '<script>window.pwned = "script"</script>',
    '<img src="x" onerror="window.pwned = \'handler\'">',
    '<iframe src="javascript:window.parent.pwned = 1"></iframe>',
    '[press me](javascript:window.pwned="link")',
    '![tracker](http://tracker.invalid/pixel.png)',
    '**kept**',
  ].join('\n\n');
  const problem = await publishedProblem(
    request,
    [{ isSample: true, input: '1\n', expectedOutput: '1\n' }],
    statement,
  );
  const elsewhere: string[] = [];
  page.on('request', (one) => {
    if (one.url().includes('tracker.invalid')) elsewhere.push(one.url());
  });
  page.on('dialog', () => elsewhere.push('dialog'));

  await page.goto(`/problems/${problem.slug}`);
  const rendered = page.locator('article .markdown');
  await expect(rendered.locator('strong')).toHaveText('kept');
  await expect(rendered.locator('script, img, iframe')).toHaveCount(0);
  await expect(rendered).toContainText('<script>');
  const link = rendered.locator('a', { hasText: 'press me' });
  expect(await link.getAttribute('href')).toBe('');
  await link.click();
  expect(await page.evaluate(() => (window as unknown as { pwned?: unknown }).pwned)).toBeUndefined();
  expect(elsewhere).toEqual([]);
});

test('logging in cannot be used to send someone to another site', async ({ page }) => {
  await page.goto(`/login?next=${encodeURIComponent('//example.com')}`);
  await page.getByLabel('Email').fill(admin().email);
  await page.getByLabel('Password').fill(admin().password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL('/problems');
});

test('the site refuses to be framed', async ({ page }) => {
  await logIn(page, admin());
  const response = await page.goto('/admin/problems');
  expect(response?.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(response?.headers()['x-frame-options']).toBe('DENY');
  await send(page.request, 'GET', '/auth/me');
});
