import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { admin, logIn, publishedProblem, setCode, signUp, submit } from './helpers.ts';

/** Prints its whole input to stdout and stderr, the obvious way to steal a test. */
const ECHO = `#include <iostream>
#include <string>

int main() {
    std::string line;
    std::getline(std::cin, line);
    std::cout << line << std::endl;
    std::cerr << line << std::endl;
    return 0;
}
`;

/** Keeps everything the browser receives: responses, and each live event. */
async function record(page: Page) {
  const bodies: Promise<string>[] = [];
  page.on('response', (response) => {
    // Event streams are recorded in the page: their bodies cannot be read here.
    if (response.headers()['content-type']?.startsWith('text/event-stream')) return;
    bodies.push(response.text().catch(() => ''));
  });
  const events: string[] = [];
  await page.exposeFunction('recordEvent', (data: string) => events.push(data));
  await page.addInitScript(() => {
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        this.addEventListener('submission', (event) => {
          void (window as unknown as { recordEvent: (data: string) => Promise<void> }).recordEvent(
            (event as MessageEvent<string>).data,
          );
        });
      }
    };
  });
  return {
    events,
    /** Everything received, and what is on screen now. */
    all: async () => [...(await Promise.all(bodies)), ...events, await page.content()].join('\n'),
  };
}

test('hidden test data never reaches a browser, not even an admin one', async ({
  page,
  browser,
  request,
}) => {
  const tag = randomUUID().slice(0, 8);
  const marks = {
    sample: `SAMPLE-${tag}`,
    hiddenInput: `HIDDEN-IN-${tag}`,
    hiddenOutput: `HIDDEN-OUT-${tag}`,
  };
  const problem = await publishedProblem(request, [
    { isSample: true, input: `${marks.sample}\n`, expectedOutput: `${marks.sample}\n` },
    { isSample: false, input: `${marks.hiddenInput}\n`, expectedOutput: `${marks.hiddenOutput}\n` },
  ]);

  const user = await record(page);
  await signUp(page);
  await page.goto(`/problems/${problem.slug}`);
  await setCode(page, ECHO);
  const id = await submit(page);
  await expect(page.getByTestId('verdict')).toHaveText('WA');
  await page.goto(`/submissions/${id}`);
  await expect(page.getByTestId('tests')).toContainText(marks.sample);
  await page.goto('/submissions');
  const direct = await (await page.request.get(`/api/v1/submissions/${id}`)).text();
  const stream = await (await page.request.get(`/api/v1/submissions/${id}/events`)).text();

  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  const seenByAdmin = await record(adminPage);
  await logIn(adminPage, admin());
  await adminPage.goto(`/submissions/${id}`);
  await expect(adminPage.getByTestId('verdict')).toHaveText('WA');
  await adminPage.goto(`/admin/problems/${problem.id}`);
  await adminPage.goto(`/admin/versions/${problem.versionId}`);
  await expect(adminPage.getByTestId('test-2')).toContainText('SHA-256');
  // A draft copied from this version, with its forms open.
  await adminPage.goto(`/admin/problems/${problem.id}`);
  await adminPage.getByRole('button', { name: 'New draft version' }).click();
  await adminPage.getByRole('button', { name: 'Replace test 2' }).click();
  await expect(adminPage.getByTestId('test-2').getByLabel('Input')).toHaveValue('');

  const received = [await user.all(), await seenByAdmin.all(), direct, stream].join('\n');
  // The same search does find what is allowed, so it is able to find things.
  expect(received).toContain(marks.sample);
  expect(user.events.join()).toContain(marks.sample);
  expect(stream).toContain(marks.sample);
  for (const hidden of [marks.hiddenInput, marks.hiddenOutput]) {
    expect(received.includes(hidden), `${hidden} reached a browser`).toBe(false);
  }
  await adminContext.close();
});
