// Receipt storage in an S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, Supabase Storage's S3 endpoint...).
// Requests are signed with AWS Signature V4 using only Node's crypto and fetch, so there is no extra package.
// The bucket must be PRIVATE. Receipts are never served by a public address: the API checks who is asking and streams the file.
//
// Environment: S3_ENDPOINT (e.g. https://s3.ap-south-1.amazonaws.com), S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID,
// S3_SECRET_ACCESS_KEY. Path-style addressing is used (endpoint/bucket/key), which every S3-compatible service accepts.
import { createHash, createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import type { ReceiptStorage } from './storage';

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const sha256hex = (d: string | Buffer) => createHash('sha256').update(d).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();
const encodeKey = (key: string) => key.split('/').map((p) => encodeURIComponent(p)).join('/');

export function readS3Config(env: NodeJS.ProcessEnv = process.env): S3Config | null {
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = env;
  if (!S3_ENDPOINT && !S3_BUCKET && !S3_ACCESS_KEY_ID) return null;
  if (!S3_ENDPOINT || !S3_REGION || !S3_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) {
    throw new Error('S3 storage needs S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY');
  }
  return { endpoint: S3_ENDPOINT.replace(/\/+$/, ''), region: S3_REGION, bucket: S3_BUCKET, accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY };
}

export class S3Storage implements ReceiptStorage {
  constructor(
    private readonly cfg: S3Config,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private sign(method: string, key: string, body: Buffer | null) {
    const url = new URL(`${this.cfg.endpoint}/${this.cfg.bucket}/${encodeKey(key)}`);
    const amzDate = this.now().toISOString().replace(/[:-]|\.\d{3}/g, ''); // 20261201T101500Z
    const day = amzDate.slice(0, 8);
    const payloadHash = sha256hex(body ?? '');
    const headers: Record<string, string> = { host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
    // Ask the service to encrypt at rest too (ignored by services that always do).
    if (method === 'PUT') headers['x-amz-server-side-encryption'] = 'AES256';
    const names = Object.keys(headers).sort();
    const canonical = [method, url.pathname, '', ...names.map((n) => `${n}:${headers[n]}`), '', names.join(';'), payloadHash].join('\n');
    const scope = `${day}/${this.cfg.region}/s3/aws4_request`;
    const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonical)].join('\n');
    const signingKey = hmac(hmac(hmac(hmac(`AWS4${this.cfg.secretAccessKey}`, day), this.cfg.region), 's3'), 'aws4_request');
    const signature = createHmac('sha256', signingKey).update(toSign).digest('hex');
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
    return { url: url.toString(), headers };
  }

  private async call(method: 'PUT' | 'GET' | 'DELETE', key: string, body: Buffer | null = null) {
    const { url, headers } = this.sign(method, key, body);
    const res = await this.fetchImpl(url, { method, headers, body: body ? new Uint8Array(body) : undefined, signal: AbortSignal.timeout(60_000) });
    return res;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const res = await this.call('PUT', key, data);
    if (!res.ok) throw new Error(`Receipt storage could not save the file (HTTP ${res.status})`);
  }

  async getBuffer(key: string): Promise<Buffer> {
    const res = await this.call('GET', key);
    if (!res.ok) throw new Error(`Receipt storage could not read the file (HTTP ${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  async getStream(key: string): Promise<Readable> {
    return Readable.from(await this.getBuffer(key));
  }

  async delete(key: string): Promise<void> {
    const res = await this.call('DELETE', key);
    // S3 answers 204 whether or not the object existed; a 404 means the same thing for us.
    if (!res.ok && res.status !== 404) throw new Error(`Receipt storage could not delete the file (HTTP ${res.status})`);
  }
}
