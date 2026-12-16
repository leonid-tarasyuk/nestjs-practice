import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { configurePublicBaseUrl } from './public-url';
import { StorageService } from './storage.service';

const CONTENT_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/**
 * Stores files in an S3 bucket. Locally the bucket lives in an emulator (moto), selected by
 * AWS_S3_ENDPOINT; in AWS the endpoint is empty and credentials come from the IAM role.
 */
@Injectable()
export class S3StorageService extends StorageService {
  private readonly logger = new Logger(S3StorageService.name);
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: ConfigService) {
    super();
    const endpoint = config.get<string>('AWS_S3_ENDPOINT');
    const clientConfig: S3ClientConfig = {
      region: config.getOrThrow<string>('AWS_REGION'),
      forcePathStyle: Boolean(config.get<boolean>('AWS_S3_FORCE_PATH_STYLE')),
    };
    if (endpoint) clientConfig.endpoint = endpoint;
    this.client = new S3Client(clientConfig);
    this.bucket = config.getOrThrow<string>('AWS_S3_MEDIA_BUCKET');
    configurePublicBaseUrl(config.getOrThrow<string>('AWS_S3_PUBLIC_URL'));
  }

  async save(folder: string, originalName: string, content: Buffer): Promise<string> {
    const ext = extname(originalName).toLowerCase();
    const key = `${folder}/${randomUUID()}${ext}`;
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: content,
        ContentType: CONTENT_TYPES[ext] ?? 'application/octet-stream',
      }),
    );
    this.logger.log(`Stored file ${key}`);
    return key;
  }

  /** S3 treats deleting a missing key as success, which keeps delete() idempotent. */
  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    this.logger.log(`Deleted file ${key}`);
  }
}
