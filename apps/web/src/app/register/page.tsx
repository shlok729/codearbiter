import { AuthForm } from '../../components/auth-form';
import { safeNextPath } from '../../lib/next-path';

export default async function RegisterPage({ searchParams }: PageProps<'/register'>) {
  return <AuthForm mode="register" next={safeNextPath((await searchParams)['next'])} />;
}
