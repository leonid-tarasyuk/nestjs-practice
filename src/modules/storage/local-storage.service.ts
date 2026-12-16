import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { StorageService } from './storage.service';

@Injectable()
export class LocalStorageService extends StorageService {
  private readonly logger = new Logger(LocalStorageService.name);
  readonly root: string;

  constructor(config: ConfigService) {
    super();
    this.root = resolve(config.getOrThrow<string>('UPLOAD_DIR'));
  }

  async save(folder: string, originalName: string, content: Buffer): Promise<string> {
    const key = `${folder}/${randomUUID()}${extname(originalName).toLowerCase()}`;
    await mkdir(join(this.root, folder), { recursive: true });
    await writeFile(join(this.root, key), content);
    this.logger.log(`Stored file ${key}`);
    return key;
  }

  /**
   * Idempotent: a file that is already gone counts as deleted, so a lost file can never
   * make its pizza undeletable. Any other error (permissions, I/O) is rethrown.
   */
  async delete(key: string): Promise<void> {
    const fullPath = resolve(this.root, key);
    const rel = relative(this.root, fullPath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`Refusing to delete a file outside the storage root: ${key}`);
    }
    try {
      await unlink(fullPath);
      this.logger.log(`Deleted file ${key}`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      this.logger.warn(`File ${key} was already missing, treating it as deleted`);
    }
  }
}
