import { beforeEach, describe, expect, it, vi } from 'vitest';

const { send, clientConfigs } = vi.hoisted(() => ({
  send: vi.fn(),
  clientConfigs: [] as unknown[],
}));

vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: class {
    constructor(config: unknown) {
      clientConfigs.push(config);
    }
    send = send;
  },
  PutObjectCommand: class {
    constructor(readonly input: unknown) {}
  },
  DeleteObjectCommand: class {
    constructor(readonly input: unknown) {}
  },
}));

import { Pizza } from '../pizzas/entities/pizza.entity';
import { publicUrl } from './public-url';
import { S3StorageService } from './s3-storage.service';

const settings: Record<string, unknown> = {
  AWS_REGION: 'eu-central-1',
  AWS_S3_MEDIA_BUCKET: 'pizza-media',
  AWS_S3_ENDPOINT: '',
  AWS_S3_FORCE_PATH_STYLE: false,
  AWS_S3_PUBLIC_URL: 'https://cdn.example.com/media/',
};
const config = (overrides: Record<string, unknown> = {}) => {
  const values = { ...settings, ...overrides };
  return { get: (key: string) => values[key], getOrThrow: (key: string) => values[key] } as never;
};

describe('S3StorageService', () => {
  let storage: S3StorageService;

  beforeEach(() => {
    send.mockReset().mockResolvedValue({});
    clientConfigs.length = 0;
    storage = new S3StorageService(config());
  });

  it.each([
    ['image.png', 'png', 'image/png'],
    ['image.jpg', 'jpg', 'image/jpeg'],
    ['image.webp', 'webp', 'image/webp'],
  ])('save puts %s under pizzas/<uuid> with its content type', async (name, ext, contentType) => {
    const body = Buffer.from('x');
    const key = await storage.save('pizzas', name, body);

    expect(key).toMatch(new RegExp(`^pizzas/[0-9a-f-]{36}\\.${ext}$`));
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { Bucket: 'pizza-media', Key: key, Body: body, ContentType: contentType },
      }),
    );
  });

  it('delete sends DeleteObject for the key', async () => {
    await storage.delete('pizzas/a.png');
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ input: { Bucket: 'pizza-media', Key: 'pizzas/a.png' } }),
    );
  });

  // The pizza delete transaction relies on this to roll back.
  it('delete propagates S3 errors', async () => {
    const error = new Error('AccessDenied');
    send.mockRejectedValue(error);
    await expect(storage.delete('pizzas/a.png')).rejects.toBe(error);
  });

  it('talks to real S3 (no endpoint) when AWS_S3_ENDPOINT is empty', () => {
    expect(clientConfigs[0]).toEqual({ region: 'eu-central-1', forcePathStyle: false });
  });

  it('uses the emulator endpoint and path-style URLs when configured', () => {
    new S3StorageService(
      config({ AWS_S3_ENDPOINT: 'http://localhost:5000', AWS_S3_FORCE_PATH_STYLE: true }),
    );
    expect(clientConfigs[1]).toEqual({
      region: 'eu-central-1',
      endpoint: 'http://localhost:5000',
      forcePathStyle: true,
    });
  });

  it('serves images from AWS_S3_PUBLIC_URL (single slash between base and key)', () => {
    expect(publicUrl('pizzas/a.png')).toBe('https://cdn.example.com/media/pizzas/a.png');
    const pizza = Object.assign(new Pizza(), { imagePath: 'pizzas/b.webp' });
    expect(pizza.imageUrl).toBe('https://cdn.example.com/media/pizzas/b.webp');
    expect(Object.assign(new Pizza(), { imagePath: null }).imageUrl).toBeNull();
  });
});
