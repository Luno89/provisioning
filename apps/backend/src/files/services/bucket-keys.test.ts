import { describe, expect, it } from 'vitest';
import { s3AddressOf } from './bucket-keys.js';

describe('the S3 address of a bucket\'s endpoint', () => {
  it('reads host, port and TLS from the endpoint, refusing one that is not http or https', () => {
    expect(s3AddressOf('https://s3.gra.io.cloud.ovh.net/')).toEqual({ endPoint: 's3.gra.io.cloud.ovh.net', port: 443, useSSL: true });
    expect(s3AddressOf('http://127.0.0.1:9000')).toEqual({ endPoint: '127.0.0.1', port: 9000, useSSL: false });
    expect(() => s3AddressOf('ftp://example.test')).toThrow(/not an http or https address/);
  });
});
