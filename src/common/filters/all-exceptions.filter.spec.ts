import { Logger, NotFoundException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AllExceptionsFilter } from './all-exceptions.filter';

function pgError(code: string, parameters: unknown[] = []) {
  return new QueryFailedError('UPDATE ...', parameters, Object.assign(new Error('db'), { code }));
}

const hostFor = (req: object, res: object) =>
  ({ switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) }) as never;

describe('AllExceptionsFilter', () => {
  let notifications: { notify: ReturnType<typeof vi.fn> };
  let filter: AllExceptionsFilter;
  let res: { status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> };
  let host: never;

  beforeEach(() => {
    notifications = { notify: vi.fn() };
    filter = new AllExceptionsFilter(notifications as never);
    res = { status: vi.fn(), json: vi.fn() };
    res.status.mockReturnValue(res);
    host = {
      switchToHttp: () => ({
        getRequest: () => ({ method: 'PATCH', url: '/api/pizzas/1' }),
        getResponse: () => res,
      }),
    } as never;
  });

  it.each([
    ['23502', 'not_null_violation'],
    ['23514', 'check_violation'],
    ['22003', 'numeric_value_out_of_range'],
    // A NUL byte (\u0000) in any string passes class-validator but PostgreSQL rejects it.
    ['22021', 'character_not_in_repertoire'],
    ['22P05', 'untranslatable_character'],
  ])('maps PostgreSQL %s (%s) to 400 without a critical alert', (code) => {
    filter.catch(pgError(code), host);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('maps 23505 (unique_violation) to 409', () => {
    filter.catch(pgError('23505'), host);
    expect(res.status).toHaveBeenCalledWith(409);
  });

  it('keeps HttpException status and message', () => {
    filter.catch(new NotFoundException('Pizza not found'), host);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Pizza not found' }));
  });

  it('returns 500 and sends a critical alert for unknown errors', () => {
    filter.catch(new Error('boom'), host);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'system.critical-error', message: 'boom' }),
    );
  });

  // E.g. the AWS SDK raises an AggregateError with an empty message when S3 is unreachable; the
  // notification contract requires a non-empty message.
  it.each([
    [new AggregateError([], ''), 'AggregateError'],
    ['', 'Error'],
  ])('alerts with a non-empty message for %o', (exception, expected) => {
    filter.catch(exception, host);
    expect(notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'system.critical-error', message: expected }),
    );
  });

  describe('5xx logging and alerts', () => {
    let errorLog: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      errorLog = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => errorLog.mockRestore());

    // QueryFailedError carries the SQL and its parameters: emails, password and token hashes.
    it('never logs the SQL parameters of a database error', () => {
      const secret = '$2b$10$secret-bcrypt-hash';
      filter.catch(pgError('XX000', ['john@example.com', secret]), host);

      const logged = JSON.stringify(errorLog.mock.calls[0]);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(logged).not.toContain(secret);
      expect(logged).not.toContain('john@example.com');
      expect(logged).toContain('XX000');
    });

    // The alert key is the route template: ids and query strings cannot multiply the emails.
    it('uses the route template, without ids or query, as the alert context', () => {
      const req = {
        method: 'GET',
        url: '/api/pizzas/5f1c?x=1',
        route: { path: '/api/pizzas/:id' },
      };
      filter.catch(new Error('boom'), hostFor(req, res));

      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({ context: 'GET /api/pizzas/:id' }),
      );
    });

    it('falls back to the path without the query string when no route matched', () => {
      filter.catch(
        new Error('boom'),
        hostFor({ method: 'POST', url: '/api/x?r=1', path: '/api/x' }, res),
      );

      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({ context: 'POST /api/x' }),
      );
    });
  });
});
