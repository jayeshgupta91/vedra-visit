/**
 * @file app.setup.spec.ts
 * @module app
 *
 * Tests the slow-request timeouts of the HTTP server (SECURITY_PLAN A14): the production values,
 * and that a client that sends its request head too slowly is disconnected (a real socket
 * against a plain Node server with a short connection-check interval, so the test is quick).
 */
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { describe, expect, it } from 'vitest';
import { SERVER_TIMEOUTS, applyServerTimeouts } from './app.setup.js';

describe('applyServerTimeouts (A14)', () => {
  it('sets 20 s for the headers and 60 s for the whole request', () => {
    const server = applyServerTimeouts(createServer());
    expect(SERVER_TIMEOUTS).toEqual({ headersMs: 20_000, requestMs: 60_000 });
    expect(server.headersTimeout).toBe(20_000);
    expect(server.requestTimeout).toBe(60_000);
  });

  it('never sets a headers timeout above the request timeout', () => {
    const server = applyServerTimeouts(createServer(), { headersMs: 5_000, requestMs: 1_000 });
    expect(server.headersTimeout).toBe(1_000);
  });

  it('drops a client that never finishes its request head', async () => {
    const server = createServer({ connectionsCheckingInterval: 50 }, (_req, res) => res.end('ok'));
    applyServerTimeouts(server, { headersMs: 300, requestMs: 1_000 });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      const started = Date.now();
      const reply = await new Promise<string>((resolve, reject) => {
        const socket = connect(port, '127.0.0.1', () => {
          // Half a request head, then silence (slowloris).
          socket.write('GET / HTTP/1.1\r\nHost: x\r\n');
        });
        let data = '';
        socket.on('data', (chunk) => (data += chunk.toString()));
        socket.on('close', () => resolve(data));
        socket.on('error', reject);
      });
      // Node answers 408 Request Timeout and closes the socket.
      expect(reply).toContain('408');
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
