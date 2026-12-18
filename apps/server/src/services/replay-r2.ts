import { createHash, createHmac } from 'node:crypto';
import type { ReplayR2Config } from '../config.js';

export interface ReplayObjectStore {
  publicUrl(filename: string): string;
  put(filename: string, body: Uint8Array, signal?: AbortSignal): Promise<string>;
  delete(filename: string): Promise<void>;
}

const emptyPayloadHash = createHash('sha256').update('').digest('hex');

function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

export function signS3Request(input: {
  method: 'PUT' | 'DELETE';
  endpoint: string;
  bucket: string;
  key: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  payloadHash: string;
  contentType?: string;
  cacheControl?: string;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const base = new URL(input.endpoint);
  const { amzDate, dateStamp } = formatAmzDate(input.now ?? new Date());
  const keySegments = input.key.split('/').filter(Boolean).map(encodeRfc3986).join('/');
  const canonicalUri = '/' + encodeRfc3986(input.bucket) + '/' + keySegments;

  const signed: Record<string, string> = {
    host: base.host,
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': amzDate,
  };
  if (input.contentType) signed['content-type'] = input.contentType;
  if (input.cacheControl) signed['cache-control'] = input.cacheControl;

  const headerNames = Object.keys(signed).sort();
  const canonicalHeaders = headerNames.map(name => name + ':' + signed[name]!.trim() + '\n').join('');
  const signedHeaders = headerNames.join(';');
  const canonicalRequest = [
    input.method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join('\n');

  const credentialScope = dateStamp + '/' + input.region + '/s3/aws4_request';
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmac('AWS4' + input.secretAccessKey, dateStamp);
  const kRegion = hmac(kDate, input.region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const headers: Record<string, string> = {
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': amzDate,
    Authorization: 'AWS4-HMAC-SHA256 Credential=' + input.accessKeyId + '/' + credentialScope +
      ', SignedHeaders=' + signedHeaders + ', Signature=' + signature,
  };
  if (input.contentType) headers['content-type'] = input.contentType;
  if (input.cacheControl) headers['cache-control'] = input.cacheControl;

  return { url: base.origin + canonicalUri, headers };
}

export function createR2ReplayStore(
  config: ReplayR2Config,
  fetchImpl: typeof fetch = fetch,
): ReplayObjectStore {
  const objectKey = (filename: string) => (config.prefix ? config.prefix + '/' + filename : filename);
  const publicUrl = (filename: string) => config.publicBaseUrl + '/' + objectKey(filename);

  return {
    publicUrl,
    async put(filename, body, signal) {
      const key = objectKey(filename);
      const { url, headers } = signS3Request({
        method: 'PUT',
        endpoint: config.endpoint,
        bucket: config.bucket,
        key,
        region: config.region,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        payloadHash: sha256Hex(body),
        contentType: 'video/mp4',
        cacheControl: 'public, max-age=2592000, immutable',
      });
      const response = await fetchImpl(url, {
        method: 'PUT',
        headers: { ...headers, 'content-length': String(body.byteLength) },
        // A plain ArrayBuffer-backed view satisfies both Node's and the DOM's BodyInit (the mobile project typechecks this file too).
        body: new Uint8Array(body.buffer as ArrayBuffer, body.byteOffset, body.byteLength),
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) {
        throw new Error('R2 replay upload failed with HTTP ' + response.status);
      }
      return publicUrl(filename);
    },
    async delete(filename) {
      const key = objectKey(filename);
      const { url, headers } = signS3Request({
        method: 'DELETE',
        endpoint: config.endpoint,
        bucket: config.bucket,
        key,
        region: config.region,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        payloadHash: emptyPayloadHash,
      });
      const response = await fetchImpl(url, {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok && response.status !== 404) {
        throw new Error('R2 replay delete failed with HTTP ' + response.status);
      }
    },
  };
}
