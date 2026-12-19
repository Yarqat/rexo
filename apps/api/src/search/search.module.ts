import { Module } from '@nestjs/common';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

/** One search across everything an administrator may see, for the admin panel's search box. */
@Module({
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}
