import type { OpenAPIObject } from '@nestjs/swagger';
import { describe, expect, it } from 'vitest';
import { addCommonErrorResponses } from './common-responses';

const ERROR_REF = { $ref: '#/components/schemas/ErrorResponseDto' };

function doc(paths: OpenAPIObject['paths']): OpenAPIObject {
  return { openapi: '3.0.0', info: { title: 't', version: '1' }, paths } as OpenAPIObject;
}

describe('addCommonErrorResponses', () => {
  it('adds 400 to routes with path/query parameters or a body, and 429 to every route', () => {
    const document = addCommonErrorResponses(
      doc({
        '/pizzas/{id}': {
          get: {
            parameters: [{ name: 'id', in: 'path', required: true }],
            responses: { '200': { description: 'ok' } },
          },
        },
        '/ingredients': {
          post: {
            requestBody: { content: {} },
            responses: { '201': { description: 'ok' } },
          },
        },
        '/cart': { get: { responses: { '200': { description: 'ok' } } } },
      }),
    );

    const byPath = (path: string, method: 'get' | 'post') =>
      document.paths[path][method]!.responses;
    expect(byPath('/pizzas/{id}', 'get')['400']).toMatchObject({
      content: { 'application/json': { schema: ERROR_REF } },
    });
    expect(byPath('/ingredients', 'post')['400']).toBeDefined();
    expect(byPath('/cart', 'get')['400']).toBeUndefined();
    for (const [path, method] of [
      ['/pizzas/{id}', 'get'],
      ['/ingredients', 'post'],
      ['/cart', 'get'],
    ] as const) {
      expect(byPath(path, method)['429']).toMatchObject({
        content: { 'application/json': { schema: ERROR_REF } },
      });
    }
  });

  it('keeps responses a route already documents', () => {
    const custom = { description: 'custom' };
    const document = addCommonErrorResponses(
      doc({
        '/auth/login': {
          post: {
            requestBody: { content: {} },
            responses: { '400': custom, '429': custom },
          },
        },
      }),
    );
    expect(document.paths['/auth/login'].post!.responses).toEqual({ '400': custom, '429': custom });
  });

  it('ignores header parameters and skips the unthrottled health check', () => {
    const document = addCommonErrorResponses(
      doc({
        '/health': {
          get: {
            parameters: [{ name: 'x-trace', in: 'header' }],
            responses: { '200': { description: 'ok' } },
          },
        },
      }),
    );
    expect(document.paths['/health'].get!.responses).toEqual({ '200': { description: 'ok' } });
  });
});
