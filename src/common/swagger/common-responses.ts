import type { OpenAPIObject } from '@nestjs/swagger';

/** Routes excluded from rate limiting with @SkipThrottle (no 429 possible). */
const UNTHROTTLED_PATHS = new Set(['/health']);
const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'options', 'head'] as const;

const errorResponse = (description: string) => ({
  description,
  content: {
    'application/json': { schema: { $ref: '#/components/schemas/ErrorResponseDto' } },
  },
});

/**
 * Documents the error responses the global pipes and guards can return on any route, so every
 * controller does not have to repeat them:
 * - 400 from ValidationPipe / ParseUUIDPipe on routes with path or query parameters or a body;
 * - 429 from the global ThrottlerGuard on every rate-limited route.
 * A response a route already documents (with a more specific description) is kept.
 */
export function addCommonErrorResponses(document: OpenAPIObject): OpenAPIObject {
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const responses = operation.responses;

      const validated =
        !!operation.requestBody ||
        (operation.parameters ?? []).some(
          (param) => 'in' in param && (param.in === 'path' || param.in === 'query'),
        );
      if (validated && !responses['400']) {
        responses['400'] = errorResponse('Validation failed (invalid parameter or body)');
      }
      if (!UNTHROTTLED_PATHS.has(path) && !responses['429']) {
        responses['429'] = errorResponse('Too many requests (rate limit exceeded)');
      }
    }
  }
  return document;
}
