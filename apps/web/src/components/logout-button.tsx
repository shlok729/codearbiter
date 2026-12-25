'use client';

import { apiVoid } from '../lib/api';
import { errorMessage } from '../lib/messages';
import { useAction } from './use-action';

export function LogoutButton() {
  const { pending, error, run } = useAction();
  const logout = () =>
    run(async () => {
      await apiVoid('/auth/logout', { method: 'POST' });
      // A full load, so that nothing of this account stays in memory.
      window.location.assign('/problems');
    });

  return (
    <>
      {error !== null && <span className="text-sm text-rose-300">{errorMessage(error)}</span>}
      <button type="button" className="btn" disabled={pending} onClick={() => void logout()}>
        Log out
      </button>
    </>
  );
}
