import { Inject, Injectable } from '@nestjs/common';
import * as http from 'http';
import * as net from 'net';
import { Duplex } from 'stream';
import { URL } from 'url';
import { FRONT_API_CONFIG } from '../config/boot.module';
import { backendPortFor, FrontApiConfig } from '../config/config';
import { canWrite } from '../http/response';

// Forwarding of every unlisted request to BACKEND_URL. The raw request is
// piped unchanged (no body parsing, host rewritten), the upstream answer is
// passed back without transfer-encoding. No response budget applies here.
@Injectable()
export class BackendForwardService {
  constructor(@Inject(FRONT_API_CONFIG) private readonly config: FrontApiConfig) {}

  proxy(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!canWrite(res)) return;
    const target = new URL(this.config.backendUrl);
    const opts = {
      hostname: target.hostname,
      port: backendPortFor(target),
      path: req.url ?? '/',
      method: req.method,
      headers: { ...req.headers, host: target.host },
    };
    const p = http.request(opts, (up) => {
      const chunks: Buffer[] = [];
      up.on('data', (c: Buffer) => chunks.push(c));
      up.on('end', () => {
        if (!canWrite(res)) return;
        const body = Buffer.concat(chunks);
        const headers = { ...up.headers };
        delete headers['transfer-encoding'];
        res.writeHead(up.statusCode as number, headers);
        res.end(body);
      });
    });
    // Set before p.destroy() cuts the upstream request for a client that went
    // away, so the "socket hang up" it then reports is not logged as an error.
    let isClientGone = false;
    p.on('error', (err) => {
      if (!isClientGone) console.error('proxy error', err.message);
      if (!canWrite(res)) return;
      res.writeHead(503, {
        'content-type': 'application/json',
        'retry-after': '30',
        'access-control-allow-origin': '*',
      });
      res.end(JSON.stringify({ statusCode: 503, message: 'backend-api unavailable', retryAfter: 30 }));
    });
    res.on('finish', () => p.destroy());
    res.on('close', () => {
      // A response closed before it ended: the client went away.
      if (!res.writableEnded) isClientGone = true;
      p.destroy();
    });
    // An aborted request also closes its response; the flag is set here too so
    // the result does not depend on the order of the two events.
    req.on('aborted', () => {
      isClientGone = true;
      p.destroy();
    });
    req.pipe(p);
  }

  // WebSocket and other upgrades of unlisted paths are tunnelled to
  // BACKEND_URL as raw TCP.
  tunnel(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const target = new URL(this.config.backendUrl);
    const port = backendPortFor(target);
    const up = net.connect(port, target.hostname, () => {
      if (socket.destroyed) {
        up.destroy();
        return;
      }
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      const headers = { ...req.headers, host: target.host };
      for (const [k, v] of Object.entries(headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
          for (const item of v) lines.push(`${k}: ${item}`);
        } else {
          lines.push(`${k}: ${v}`);
        }
      }
      up.write(lines.join('\r\n') + '\r\n\r\n');
      if (head && head.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
    socket.once('close', () => up.destroy());
    up.once('close', () => socket.destroy());
  }
}
