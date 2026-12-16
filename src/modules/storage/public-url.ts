/**
 * Public base URL of stored files (AWS_S3_PUBLIC_URL: the bucket's URL or a CloudFront domain).
 * Kept at module level because entity getters such as Pizza.imageUrl cannot inject config;
 * S3StorageService sets it when the app starts.
 */
let baseUrl = '';

export function configurePublicBaseUrl(base: string): void {
  baseUrl = base.replace(/\/+$/, '');
}

/** Public URL of a stored object, e.g. `<base>/pizzas/<uuid>.png`. */
export function publicUrl(key: string): string {
  return `${baseUrl}/${key.replace(/^\/+/, '')}`;
}
