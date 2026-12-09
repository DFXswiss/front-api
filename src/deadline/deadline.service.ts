import { Injectable } from '@nestjs/common';
import { IncomingMessage, ServerResponse } from 'http';
import { MAX_RESPONSE_MS } from '../config/config';
import { sendJson } from '../http/response';

// The 100 ms budget of a known (listed) request. It is attached only to
// requests this process answers itself, never to forwarded ones.
@Injectable()
export class DeadlineService {
  logDeadlineError(req: IncomingMessage): void {
    console.error('ERROR response exceeded ' + MAX_RESPONSE_MS + 'ms', req.method, req.url);
  }

  attachResponseBudget(req: IncomingMessage, res: ServerResponse, budgetMs?: number): boolean {
    const asked = budgetMs === undefined ? MAX_RESPONSE_MS : budgetMs;
    const limit = Math.min(MAX_RESPONSE_MS, asked);
    const fireAt = Math.max(1, limit - 10);
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
    };
    const timer = setTimeout(() => {
      if (settled) return;
      this.logDeadlineError(req);
      if (!res.headersSent) {
        sendJson(res, 503, { statusCode: 503, message: 'response deadline exceeded', retryAfter: 1 }, 'local', {
          connection: 'close',
          'retry-after': '1',
        });
        return;
      }
      if (!res.destroyed) req.destroy();
    }, fireAt);
    const hard = setTimeout(() => {
      if (settled) return;
      this.logDeadlineError(req);
      if (!res.destroyed) req.destroy();
      finish();
    }, limit);
    timer.unref();
    hard.unref();
    res.on('finish', finish);
    res.on('close', finish);
    return true;
  }
}
