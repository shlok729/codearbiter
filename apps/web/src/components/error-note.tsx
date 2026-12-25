import { errorDetails, errorMessage } from '../lib/messages';

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const details = errorDetails(error);
  return (
    <div role="alert" data-testid="error-note" className="note note-error">
      <p>{errorMessage(error)}</p>
      {details.length > 0 && (
        <ul className="mt-1 list-disc pl-5">
          {details.map((detail) => (
            <li key={detail}>{detail}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
