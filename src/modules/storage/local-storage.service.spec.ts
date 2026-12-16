import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalStorageService } from './local-storage.service';

describe('LocalStorageService', () => {
  let root: string;
  let storage: LocalStorageService;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'storage-'));
    storage = new LocalStorageService({ getOrThrow: () => root } as never);
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  it('saves a file and deletes it by key', async () => {
    const key = await storage.save('pizzas', 'image.png', Buffer.from('x'));
    expect(await readdir(join(root, 'pizzas'))).toHaveLength(1);

    await storage.delete(key);
    expect(await readdir(join(root, 'pizzas'))).toHaveLength(0);
  });

  it('treats an already missing file as deleted (idempotent delete)', async () => {
    await expect(storage.delete('pizzas/missing.png')).resolves.toBeUndefined();
  });

  it('refuses keys that escape the root, including sibling folders with the same prefix', async () => {
    await expect(storage.delete('../outside.png')).rejects.toThrow(/outside the storage root/);
    await expect(storage.delete(`../${root.split(/[\\/]/).pop()}-evil/x.png`)).rejects.toThrow(
      /outside the storage root/,
    );
  });
});
