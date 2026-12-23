/**
 * The judge itself failed: Docker is unavailable, an image is missing, or the
 * supervisor gave no valid report. The caller may retry. Never a user verdict.
 */
export class InfrastructureError extends Error {
  override readonly name = 'InfrastructureError';
}
