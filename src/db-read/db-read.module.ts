import { Module } from '@nestjs/common';
import { DbReadService } from './db-read.service';

@Module({
  providers: [DbReadService],
  exports: [DbReadService],
})
export class DbReadModule {}
