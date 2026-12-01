import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { S3Storage, readS3Config } from '../src/s3Storage';

// A tiny stand-in for an S3 service: it keeps objects in memory and checks that each request is shaped and signed the way
// S3 expects. It is NOT a real S3 service, so a real bucket still needs a manual check before this is called done.
describe('S3-compatible receipt storage', () => {
  const objects = new Map<string, Buffer>();
  const seen: { method: string; sse: string | undefined; hash: string | undefined }[] = [];
  let server: http.Server;
  let base = '';

  before(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const path = decodeURIComponent((req.url ?? '').split('?')[0]);
        const auth = String(req.headers.authorization);
        seen.push({
          method: req.method ?? '',
          sse: req.headers['x-amz-server-side-encryption'] as string | undefined,
          hash: req.headers['x-amz-content-sha256'] as string | undefined,
        });
        const shape = /^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/ap-south-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date(;x-amz-server-side-encryption)?, Signature=[0-9a-f]{64}$/;
        if (!shape.test(auth)) {
          res.statusCode = 403;
          res.end();
          return;
        }
        if (req.method === 'PUT') {
          objects.set(path, Buffer.concat(chunks));
          res.statusCode = 200;
          res.end();
        } else if (req.method === 'GET') {
          const found = objects.get(path);
          res.statusCode = found ? 200 : 404;
          res.end(found);
        } else if (req.method === 'DELETE') {
          objects.delete(path);
          res.statusCode = 204;
          res.end();
        } else {
          res.statusCode = 405;
          res.end();
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => server.close());

  const make = () => new S3Storage({ endpoint: base, region: 'ap-south-1', bucket: 'receipts', accessKeyId: 'AKID', secretAccessKey: 'secret' });

  it('saves, reads and deletes a file with signed requests', async () => {
    const s = make();
    const data = Buffer.from('receipt bytes');
    await s.put('org1/abc.pdf', data);
    assert.deepEqual(objects.get('/receipts/org1/abc.pdf'), data);
    assert.deepEqual(await s.getBuffer('org1/abc.pdf'), data);
    await s.delete('org1/abc.pdf');
    assert.equal(objects.has('/receipts/org1/abc.pdf'), false);
    const put = seen.find((x) => x.method === 'PUT');
    assert.equal(put?.sse, 'AES256', 'asks the service to encrypt at rest');
    assert.equal(put?.hash?.length, 64);
  });
  it('reading a missing file fails, deleting a missing file does not', async () => {
    const s = make();
    await assert.rejects(s.getBuffer('org1/missing.pdf'), /HTTP 404/);
    await s.delete('org1/missing.pdf');
  });
  it('a request the service refuses surfaces as an error', async () => {
    const bad = new S3Storage({ endpoint: base, region: 'eu-west-1', bucket: 'receipts', accessKeyId: 'AKID', secretAccessKey: 's' });
    await assert.rejects(bad.put('k.pdf', Buffer.from('x')), /HTTP 403/);
  });
  it('is configured only from complete environment settings', () => {
    assert.equal(readS3Config({}), null);
    assert.throws(() => readS3Config({ S3_BUCKET: 'b' }), /needs S3_ENDPOINT/);
    const c = readS3Config({ S3_ENDPOINT: 'https://s3.example.com/', S3_REGION: 'r', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 's' });
    assert.equal(c?.endpoint, 'https://s3.example.com');
  });
});
