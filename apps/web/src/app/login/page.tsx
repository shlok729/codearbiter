import { AuthForm } from '../../components/auth-form';
import { safeNextPath } from '../../lib/next-path';

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  return <AuthForm mode="login" next={safeNextPath((await searchParams)['next'])} />;
}
