import { Injectable, type PipeTransform } from '@nestjs/common';
import { ApiError } from './errors';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Path ids are UUIDs. Anything else cannot name a real item, so it gets
 * the same 404 as an id that does not exist (and never reaches the database).
 */
@Injectable()
export class IdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== 'string' || !UUID_RE.test(value)) {
      throw new ApiError(404, 'not_found', 'This item was not found. It may have been deleted.');
    }
    return value.toLowerCase();
  }
}
