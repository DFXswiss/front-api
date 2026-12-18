import { Module } from '@nestjs/common';
import { FrontServerModule } from '../front-server/front-server.module';
import { ListedRouteModule } from '../listed-route/listed-route.module';
import { VersionModule } from '../version/version.module';
import { WalletModule } from '../wallet/wallet.module';
import { ShutdownService } from './shutdown.service';

@Module({
  imports: [FrontServerModule, ListedRouteModule, VersionModule, WalletModule],
  providers: [ShutdownService],
  exports: [ShutdownService],
})
export class ShutdownModule {}
