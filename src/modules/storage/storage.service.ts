/**
 * Abstraction over the file storage backend.
 * Business code depends on this class only, so the local implementation
 * can be swapped (e.g. for S3) without touching services.
 */
export abstract class StorageService {
  /** Stores a file and returns its key (path relative to the storage root). */
  abstract save(folder: string, originalName: string, content: Buffer): Promise<string>;

  /**
   * Deletes a file by key. A file that does not exist counts as deleted (idempotent);
   * any other failure must throw, so callers can roll their transaction back.
   */
  abstract delete(key: string): Promise<void>;
}
