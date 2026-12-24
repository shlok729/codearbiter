import { apiUrl } from '../../../../lib/api-url';
import { forward } from '../../../../lib/proxy';

export const dynamic = 'force-dynamic';

const handler = (request: Request) => forward(request, apiUrl());

export { handler as DELETE, handler as GET, handler as PATCH, handler as POST };
