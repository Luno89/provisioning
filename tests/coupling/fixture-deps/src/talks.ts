import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { request } from 'node:http';
import { connect as http2Connect } from 'node:http2';

export const overTls = () => tlsConnect({ host: 'example.org', port: 443 });
export const overNet = () => netConnect({ host: 'example.org', port: 80 });
export const overHttp = () => request('http://example.org/');
export const overHttp2 = () => http2Connect('https://example.org');
export const overFetch = () => fetch('https://example.org/');
