import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/audit.module';
import { ClubsModule } from '@/modules/clubs/clubs.module';
import { StorageModule } from '@/modules/storage/storage.module';
import { BilliardTable } from '@/modules/tables/entities/billiard-table.entity';
import { TableMedia } from './entities/table-media.entity';
import { BilliardTablesController } from '@/modules/tables/billiard-tables.controller';
import { AdminBilliardTablesController } from './admin-billiard-tables.controller';
import { AdminTableMediaController } from './admin-table-media.controller';
import { TableMediaJobs } from './table-media.jobs';
import { TableMediaService } from './table-media.service';
import { BilliardTablesService } from '@/modules/tables/billiard-tables.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([BilliardTable, TableMedia]),
    AuditModule,
    ClubsModule,
    StorageModule,
    JobsModule,
  ],
  controllers: [BilliardTablesController, AdminBilliardTablesController, AdminTableMediaController],
  providers: [BilliardTablesService, TableMediaService, TableMediaJobs],

  exports: [BilliardTablesService],
})
export class BilliardTablesModule {}
