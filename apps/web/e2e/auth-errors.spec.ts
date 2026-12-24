import { expect, test } from '@playwright/test';
import { newAccount, send, signUp } from './helpers.ts';

test('registration and login explain what went wrong', async ({ page, browser }) => {
  const taken = await signUp(await (await browser.newContext()).newPage());
  const register = async (username: string, email: string, password: string) => {
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Register' }).click();
  };
  const alert = page.getByTestId('error-note');

  await page.goto('/register');
  await register('a', 'not-an-email', 'short');
  await expect(alert).toContainText('username:');
  await expect(alert).toContainText('email:');
  await expect(alert).toContainText('password:');

  await register(taken.username, taken.email, taken.password);
  await expect(alert).toContainText('already taken');

  await page.goto('/login');
  await page.getByLabel('Email').fill(taken.email);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(alert).toContainText('Wrong email or password.');
});

test('too many attempts are reported with how long to wait', async ({ page }) => {
  const { email } = newAccount();
  // Ten a minute for one address and account.
  for (let count = 0; count < 10; count += 1) {
    await expect(send(page.request, 'POST', '/auth/login', { email, password: 'wrong' })).rejects.toThrow('401');
  }
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('wrong');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByTestId('error-note')).toContainText(
    /Too many requests\. Try again in \d+ s\./,
  );
});

test('closed registration is said plainly', async ({ page }) => {
  const account = newAccount();
  await page.goto(`${process.env['E2E_CLOSED_URL'] ?? ''}/register`);
  await page.getByLabel('Username').fill(account.username);
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByTestId('error-note')).toContainText(
    'Registration is closed on this server.',
  );
});
