import { OutgoingHttpHeaders, ServerResponse } from 'http';

// Writers of the answers this process gives itself. Every writer refuses once
// the response has started, ended or been destroyed (for example after the
// response deadline answered first).

export function canWrite(res: ServerResponse): boolean {
  return !res.headersSent && !res.writableEnded && !res.destroyed;
}

export function sendJson(res: ServerResponse, status: number, body: unknown, via: string, extraHeaders?: OutgoingHttpHeaders): void {
  if (!canWrite(res)) return;
  let buf: Buffer;
  if (Buffer.isBuffer(body)) {
    try {
      buf = Buffer.from(JSON.stringify(JSON.parse(body.toString('utf8')), null, 2) + '\n');
    } catch {
      buf = body;
    }
  } else {
    buf = Buffer.from(JSON.stringify(body, null, 2) + '\n');
  }
  res.writeHead(status, Object.assign({
    'content-type': 'application/json; charset=utf-8',
    'content-length': buf.length,
    'x-content-type-options': 'nosniff',
    'x-front-api': via,
    'access-control-allow-origin': '*',
  }, extraHeaders ?? {}));
  if (res.req && res.req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(buf);
}

export function rejectUnserved(res: ServerResponse): void {
  sendJson(res, 503, { statusCode: 503, message: 'not served', retryAfter: 1 }, 'local', {
    connection: 'close',
    'retry-after': '1',
  });
}
