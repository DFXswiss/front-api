import { Inject, Injectable } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import * as http from 'http';
import { Duplex } from 'stream';
import { FRONT_API_CONFIG } from '../config/boot.module';
import { FrontApiConfig } from '../config/config';
import { DbReadService } from '../db-read/db-read.service';
import { DeadlineService } from '../deadline/deadline.service';
import { BackendForwardService } from '../forward/backend-forward.service';
import { CacheRefreshService } from '../listed-route/cache-refresh.service';
import { SwaggerAllowlistService } from '../listed-route/swagger-allowlist.service';
import { UpstreamStatusService } from '../version/upstream-status.service';
import { isWalletPath, WalletForwardService } from '../wallet/wallet-forward.service';

// The HTTP server of this process. Its request listener runs before any Nest
// routing or parsing: wallet paths and every unlisted request are forwarded
// untouched from here. Only a known (listed) request gets the 100 ms budget
// and is handed to the Nest controllers.
@Injectable()
export class FrontServerService {
  readonly server: http.Server;

  constructor(
    @Inject(FRONT_API_CONFIG) private readonly config: FrontApiConfig,
    private readonly adapterHost: HttpAdapterHost,
    private readonly allowlist: SwaggerAllowlistService,
    private readonly deadline: DeadlineService,
    private readonly backendForward: BackendForwardService,
    private readonly walletForward: WalletForwardService,
    private readonly cacheRefresh: CacheRefreshService,
    private readonly upstreamStatus: UpstreamStatusService,
    private readonly dbRead: DbReadService,
  ) {
    this.server = http.createServer((req, res) => this.handleRequest(req, res));
    this.server.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head));
  }

  handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (isWalletPath(req.url)) {
      this.walletForward.proxyWallet(req, res);
      return;
    }
    if (!this.allowlist.isKnownLocalRequest(req)) {
      this.backendForward.proxy(req, res);
      return;
    }
    this.deadline.attachResponseBudget(req, res);
    this.adapterHost.httpAdapter.getInstance()(req, res);
  }

  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    if (isWalletPath(req.url)) {
      if (!socket.destroyed) socket.destroy();
      return;
    }
    if (this.allowlist.isKnownLocalRequest(req)) {
      if (!socket.destroyed) socket.destroy();
      return;
    }
    this.backendForward.tunnel(req, socket, head);
  }

  boot(): void {
    this.server.listen(this.config.port, this.config.bind, () => {
      console.log(`front-api listening on ${this.config.bind}:${this.config.port}`);
      this.dbRead.startBackgroundRefresh();
      this.cacheRefresh.startBackgroundRefresh();
      this.upstreamStatus.startBackgroundChecks();
    });
  }

  maybeExitAfterBoot(): boolean {
    if (process.env.FRONT_API_EXIT_AFTER_BOOT !== '1') return false;
    this.server.once('listening', () => {
      setTimeout(() => process.exit(0), 200);
    });
    this.server.once('error', () => process.exit(1));
    return true;
  }
}
