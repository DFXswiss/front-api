import { Module } from '@nestjs/common';
import { DbReadModule } from '../db-read/db-read.module';
import { UpstreamModule } from '../upstream/upstream.module';
import { CacheRefreshService } from './cache-refresh.service';
import { ListedRouteCacheService } from './listed-route-cache.service';
import { ListedRouteController } from './listed-route.controller';
import { SwaggerAllowlistService } from './swagger-allowlist.service';

@Module({
  imports: [UpstreamModule, DbReadModule],
  controllers: [ListedRouteController],
  providers: [SwaggerAllowlistService, ListedRouteCacheService, CacheRefreshService],
  exports: [SwaggerAllowlistService, ListedRouteCacheService, CacheRefreshService],
})
export class ListedRouteModule {}
