import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth } from '@/modules/auth/decorators/auth.decorator';
import { BilliardTablesService } from './billiard-tables.service';
import { GetBilliardTablesQueryDto } from './dto/get-billiard-tables-query.dto';
import { TableMediaService } from './table-media.service';

// Read-only for any logged-in user (players need the tables to book them).
// Changes live in AdminBilliardTablesController, so roles are set once per class, not per method.
@Auth()
@ApiTags('tables')
@Controller('tables')
export class BilliardTablesController {
  constructor(
    private readonly tablesService: BilliardTablesService,
    private readonly media: TableMediaService,
  ) {}

  // GET /api/v1/tables?type=pool&status=active&page=1&limit=20
  @Get()
  findAll(@Query() query: GetBilliardTablesQueryDto) {
    return this.tablesService.findAll(query);
  }

  // GET /api/v1/tables/:id   -> the table with its gallery (signed URLs, valid for an hour)
  // The controller puts the two together: TableMediaService already depends on BilliardTablesService,
  // so the opposite injection would be a cycle.
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const table = await this.tablesService.findById(id);
    return { ...table, media: await this.media.findGallery(id) };
  }
}
