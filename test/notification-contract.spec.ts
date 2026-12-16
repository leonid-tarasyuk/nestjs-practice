import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The API and the notification service are separate packages, so the event contract exists
// twice. Both copies must stay byte-identical (line endings aside).
describe('notification event contract', () => {
  const read = (path: string) =>
    readFileSync(join(__dirname, '..', path), 'utf8').replace(/\r\n/g, '\n');

  it('is the same file in the API and in notification-service', () => {
    expect(read('src/modules/notifications/notification-events.ts')).toBe(
      read('notification-service/src/contracts/notification-events.ts'),
    );
  });
});
