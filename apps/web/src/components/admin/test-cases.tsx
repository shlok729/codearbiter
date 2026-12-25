'use client';

import { AdminTestCase, type AdminVersion } from '@codearbiter/shared';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, apiVoid } from '../../lib/api';
import { ErrorNote } from '../error-note';
import { useAction } from '../use-action';

interface Texts {
  input: string;
  expectedOutput: string;
}

const EMPTY: Texts = { input: '', expectedOutput: '' };

function TestFields({ value, onChange }: { value: Texts; onChange: (value: Texts) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label>
        <span className="label">Input</span>
        <textarea
          className="input font-mono"
          rows={4}
          value={value.input}
          onChange={(event) => onChange({ ...value, input: event.target.value })}
        />
      </label>
      <label>
        <span className="label">Expected output</span>
        <textarea
          className="input font-mono"
          rows={4}
          value={value.expectedOutput}
          onChange={(event) => onChange({ ...value, expectedOutput: event.target.value })}
        />
      </label>
    </div>
  );
}

/** A text area shows every line ending as `\n`, so compare like with like. */
const asTyped = (text: string) => text.replace(/\r\n?/g, '\n');

function SampleEditor({ test }: { test: AdminTestCase & { isSample: true } }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const [texts, setTexts] = useState<Texts>(() => ({
    input: asTyped(test.input),
    expectedOutput: asTyped(test.expectedOutput),
  }));

  // Only what was edited is sent, so untouched data keeps its exact bytes.
  const changes = {
    ...(texts.input === asTyped(test.input) ? {} : { input: texts.input }),
    ...(texts.expectedOutput === asTyped(test.expectedOutput)
      ? {}
      : { expectedOutput: texts.expectedOutput }),
  };

  const update = (body: object) =>
    run(async () => {
      await api(AdminTestCase, `/admin/test-cases/${test.id}`, { method: 'PATCH', body });
      router.refresh();
    });

  return (
    <div className="space-y-2">
      <TestFields value={texts} onChange={setTexts} />
      <ErrorNote error={error} />
      <div className="flex gap-3">
        <button
          type="button"
          className="btn"
          disabled={pending || Object.keys(changes).length === 0}
          onClick={() => void update(changes)}
        >
          Save test {test.ordinal}
        </button>
        <button type="button" className="btn" disabled={pending} onClick={() => void update({ isSample: false })}>
          Make hidden
        </button>
      </div>
    </div>
  );
}

/** Hidden tests are write-only: the form starts empty and is emptied again (D27). */
function ReplaceForm({ test }: { test: AdminTestCase }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const [texts, setTexts] = useState(EMPTY);
  const [isSample, setSample] = useState(false);

  const close = () => {
    setTexts(EMPTY);
    setSample(false);
    setOpen(false);
  };

  const replace = () =>
    run(async () => {
      await api(AdminTestCase, `/admin/test-cases/${test.id}`, {
        method: 'PATCH',
        body: { ...texts, isSample },
      });
      close();
      router.refresh();
    });

  if (!open) {
    return (
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        Replace test {test.ordinal}
      </button>
    );
  }
  return (
    <div className="space-y-2">
      <TestFields value={texts} onChange={setTexts} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="checkbox" checked={isSample} onChange={(event) => setSample(event.target.checked)} />
        Sample test
      </label>
      <ErrorNote error={error} />
      <div className="flex gap-3">
        <button type="button" className="btn btn-primary" disabled={pending} onClick={() => void replace()}>
          Save replacement
        </button>
        <button type="button" className="btn" disabled={pending} onClick={close}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function TestCase({ test, editable }: { test: AdminTestCase; editable: boolean }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const remove = () => {
    if (!window.confirm(`Delete test ${test.ordinal}?`)) return;
    void run(async () => {
      await apiVoid(`/admin/test-cases/${test.id}`, { method: 'DELETE' });
      router.refresh();
    });
  };

  return (
    <li className="card space-y-3" data-testid={`test-${test.ordinal}`}>
      <div className="flex items-center gap-3">
        <h2>
          Test {test.ordinal} · {test.isSample ? 'sample' : 'hidden'}
        </h2>
        {editable && (
          <button type="button" className="btn btn-danger ml-auto" disabled={pending} onClick={remove}>
            Delete test {test.ordinal}
          </button>
        )}
      </div>
      <ErrorNote error={error} />
      <dl className="muted grid grid-cols-[auto_1fr] gap-x-3 text-xs">
        <dt>Input</dt>
        <dd className="font-mono break-all">
          {test.inputBytes} bytes · SHA-256 {test.inputSha256}
        </dd>
        <dt>Expected</dt>
        <dd className="font-mono break-all">
          {test.expectedOutputBytes} bytes · SHA-256 {test.expectedOutputSha256}
        </dd>
      </dl>
      {test.isSample ? (
        editable ? (
          // A new hash is new data, so the fields start again from it.
          <SampleEditor key={`${test.inputSha256}${test.expectedOutputSha256}`} test={test} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <pre className="code max-h-40">{test.input}</pre>
            <pre className="code max-h-40">{test.expectedOutput}</pre>
          </div>
        )
      ) : (
        editable && <ReplaceForm test={test} />
      )}
    </li>
  );
}

function AddTest({ versionId }: { versionId: string }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const [texts, setTexts] = useState(EMPTY);
  const [isSample, setSample] = useState(false);

  const add = () =>
    run(async () => {
      await api(AdminTestCase, `/admin/versions/${versionId}/test-cases`, {
        method: 'POST',
        body: { ...texts, isSample },
      });
      setTexts(EMPTY);
      router.refresh();
    });

  return (
    <form
      className="card space-y-2"
      aria-label="Add test"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <h2>Add test</h2>
      <TestFields value={texts} onChange={setTexts} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="checkbox" checked={isSample} onChange={(event) => setSample(event.target.checked)} />
        Sample test
      </label>
      <ErrorNote error={error} />
      <button type="submit" className="btn" disabled={pending}>
        Add test
      </button>
    </form>
  );
}

export function TestCases({ version }: { version: AdminVersion }) {
  const editable = version.state === 'DRAFT';
  return (
    <section className="space-y-3" aria-label="Test cases">
      <h2>Test cases</h2>
      <p className="muted">
        The data of hidden tests can be written but never read back, so keep your own copy.
      </p>
      <ul className="space-y-3">
        {version.testCases.map((test) => (
          <TestCase key={test.id} test={test} editable={editable} />
        ))}
      </ul>
      {editable && <AddTest versionId={version.id} />}
    </section>
  );
}
