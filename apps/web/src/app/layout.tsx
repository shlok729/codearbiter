import type { Metadata } from 'next';
import { unstable_rethrow } from 'next/navigation';
import { Nav } from '../components/nav';
import { getUser } from '../lib/server-api';
import './globals.css';

export const metadata: Metadata = { title: 'CodeArbiter', description: 'Online judge' };

export default async function RootLayout({ children }: LayoutProps<'/'>) {
  // The navigation still renders when the API is down; the page says what failed.
  const user = await getUser().catch((error: unknown) => {
    // Next's own signals, such as "this page is dynamic", are not failures.
    unstable_rethrow(error);
    return null;
  });
  return (
    // Extensions such as Dark Reader change <html> before React reads it.
    <html lang="en" suppressHydrationWarning>
      <body>
        <Nav user={user} />
        {children}
      </body>
    </html>
  );
}
