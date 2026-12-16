import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { NotificationService } from '../../modules/notifications/notification.service';
import { ErrorResponseDto } from './error-response.dto';

const PG_UNIQUE_VIOLATION = '23505';
const PG_FOREIGN_KEY_VIOLATION = '23503';
const PG_NOT_NULL_VIOLATION = '23502';
const PG_CHECK_VIOLATION = '23514';
const PG_NUMERIC_OUT_OF_RANGE = '22003';
// A NUL byte (\u0000) in a string: valid JSON, but PostgreSQL text cannot store it.
const PG_CHARACTER_NOT_IN_REPERTOIRE = '22021';
const PG_UNTRANSLATABLE_CHARACTER = '22P05';

/**
 * Converts any thrown error into a uniform JSON body, logs it and
 * raises a critical-error notification for unexpected (5xx) failures.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  constructor(private readonly notifications: NotificationService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();

    const { status, message } = this.resolve(exception);
    const body: ErrorResponseDto = {
      statusCode: status,
      error: HttpStatus[status]?.replace(/_/g, ' ') ?? 'Error',
      message,
      path: req.url,
      timestamp: new Date().toISOString(),
    };

    // Route template ("/api/pizzas/:id"), not the URL: ids and query strings must not turn one
    // failure into many distinct alerts.
    const route = `${req.method} ${routeTemplate(req)}`;
    if (status >= 500) {
      const err = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error(
        { err: loggableError(err), route, url: req.originalUrl ?? req.url },
        `Unhandled error on ${route}: ${err.message}`,
      );
      this.notifications.notify({
        type: 'system.critical-error',
        // Some errors have an empty message (the AWS SDK's AggregateError when S3 is unreachable).
        message: err.message || err.name,
        stack: err.stack,
        context: route,
      });
    } else {
      this.logger.warn({ route, status, message }, `Request failed with ${status}`);
    }

    res.status(status).json(body);
  }

  private resolve(exception: unknown): { status: number; message: string | string[] } {
    if (exception instanceof HttpException) {
      const response = exception.getResponse();
      const message =
        typeof response === 'string'
          ? response
          : ((response as { message?: string | string[] }).message ?? exception.message);
      return { status: exception.getStatus(), message };
    }
    if (exception instanceof QueryFailedError) {
      const code = (exception.driverError as { code?: string }).code;
      if (code === PG_UNIQUE_VIOLATION) {
        return { status: HttpStatus.CONFLICT, message: 'Resource already exists' };
      }
      // Safety net behind DTO validation: bad input must be a 400, not a 500 + admin alert.
      if (code === PG_NOT_NULL_VIOLATION || code === PG_CHECK_VIOLATION) {
        return { status: HttpStatus.BAD_REQUEST, message: 'Invalid value for a required field' };
      }
      if (code === PG_CHARACTER_NOT_IN_REPERTOIRE || code === PG_UNTRANSLATABLE_CHARACTER) {
        return { status: HttpStatus.BAD_REQUEST, message: 'Text contains unsupported characters' };
      }
      if (code === PG_NUMERIC_OUT_OF_RANGE) {
        return { status: HttpStatus.BAD_REQUEST, message: 'Numeric value is out of range' };
      }
      if (code === PG_FOREIGN_KEY_VIOLATION) {
        return { status: HttpStatus.CONFLICT, message: 'Related resource constraint violated' };
      }
    }
    return { status: HttpStatus.INTERNAL_SERVER_ERROR, message: 'Internal server error' };
  }
}

function routeTemplate(req: Request): string {
  const template = (req.route as { path?: unknown } | undefined)?.path;
  if (typeof template === 'string') return template;
  return req.path ?? req.url.split('?')[0];
}

/**
 * What of an error goes to the log. A QueryFailedError also carries the SQL and its parameters
 * (emails, password and token hashes), so only its name, message, SQLSTATE and stack are kept.
 */
function loggableError(err: Error): object {
  if (err instanceof QueryFailedError) {
    return {
      type: err.name,
      message: err.message,
      code: (err.driverError as { code?: string }).code,
      stack: err.stack,
    };
  }
  return err;
}
