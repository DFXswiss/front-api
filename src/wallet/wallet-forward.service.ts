import { Injectable } from '@nestjs/common';
import * as http from 'http';
import { URL } from 'url';
import { backendPortFor } from '../config/config';
import { canWrite, sendJson } from '../http/response';
import { requestPath } from '../listed-route/allowlist';

export function isWalletPath(url?: string): boolean {
  const path = requestPath(url);
  return path === '/v1/wallet' || path.startsWith('/v1/wallet/');
}

// /v1/wallet and paths under it go to WALLET_API_URL, never to BACKEND_URL.
// Without a valid WALLET_API_URL they are answered 503 `wallet-api unavailable`.
@Injectable()
export class WalletForwardService {
  proxyWallet(req: http.IncomingMessage, res: http.ServerResponse): void {
    let target: URL;
    try {
      target = new URL(process.env.WALLET_API_URL as string);
    } catch {
      sendJson(res, 503, { statusCode: 503, message: 'wallet-api unavailable', retryAfter: 30 }, 'wallet', {
        connection: 'close',
        'retry-after': '30',
      });
      return;
    }
    if (!canWrite(res)) return;
    const opts = {
      hostname: target.hostname,
      port: backendPortFor(target),
      path: req.url,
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
    p.on('error', () => {
      sendJson(res, 503, { statusCode: 503, message: 'wallet-api unavailable', retryAfter: 30 }, 'wallet', {
        connection: 'close',
        'retry-after': '30',
      });
    });
    res.on('finish', () => p.destroy());
    res.on('close', () => p.destroy());
    req.on('aborted', () => p.destroy());
    req.pipe(p);
  }
}
