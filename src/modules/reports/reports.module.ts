import { Module } from '@nestjs/common';
import { ClubsModule } from '@/modules/clubs/clubs.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

// Reports -> Clubs (to check the club exists). Nothing depends on reports.
@Module({
  imports: [ClubsModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
