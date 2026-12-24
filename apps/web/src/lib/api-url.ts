/** Where this server reaches the API. Read at run time, so one build serves any address. */
export const apiUrl = (): string => process.env['API_URL'] || 'http://127.0.0.1:4000';
