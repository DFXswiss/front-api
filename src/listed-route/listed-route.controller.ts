import { Controller, Get, Req, Res } from '@nestjs/common';
import { IncomingMessage, ServerResponse } from 'http';
import { DbReadService } from '../db-read/db-read.service';
import { canWrite, rejectUnserved, sendJson } from '../http/response';
import { requestPath } from './allowlist';
import { ListedRouteCacheService } from './listed-route-cache.service';

// The listed GET/HEAD routes other than /version. Reached only for a known
// request (src/front-server); a listed route never waits on BACKEND_URL: a
// fresh cache hit, the optional database read, or 503 `not served`.
@Controller()
export class ListedRouteController {
  constructor(
    private readonly listedCache: ListedRouteCacheService,
    private readonly dbRead: DbReadService,
  ) {}

  @Get()
  redirectToSwagger(@Res() res: ServerResponse): void {
    if (!canWrite(res)) return;
    res.writeHead(302, {
      location: 'swagger',
      'x-front-api': 'local',
      'access-control-allow-origin': '*',
    });
    res.end();
  }

  @Get('*')
  answerListed(@Req() req: IncomingMessage, @Res() res: ServerResponse): void {
    const path = requestPath(req.url);
    const key = this.listedCache.cacheKey(req);
    const hit = this.listedCache.getCached(key);
    if (hit && Date.now() <= hit.exp) {
      if (!canWrite(res)) return;
      const headers = { ...hit.headers, 'content-length': hit.body.length, 'x-front-api': 'hit' };
      res.writeHead(hit.status, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(hit.body);
      return;
    }

    if (this.dbRead.readsPath(path)) {
      this.dbRead.tryDbRead(path)
        .then((body) => {
          if (!body) {
            rejectUnserved(res);
            return;
          }
          this.listedCache.putCache(key, 200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body);
          sendJson(res, 200, body, 'db');
        })
        .catch((err: Error) => {
          console.error('db-read', path, err.message);
          rejectUnserved(res);
        });
      return;
    }

    rejectUnserved(res);
  }
}
