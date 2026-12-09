import { Controller, Get, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { toCsv } from '@/common/csv/to-csv';
import { Auth } from '@/modules/auth/decorators/auth.decorator';
import { UserRole } from '@/modules/users/types/user-role.enum';
import { RevenueQueryDto } from './dto/revenue-query.dto';
import { ReportsService } from './reports.service';

// shortcut: admins only; letting a club's own staff see its reports is the policy work of lesson 28.
@Auth(UserRole.ADMIN, UserRole.SUPERADMIN)
@ApiTags('admin: reports')
@Controller('admin/clubs/:clubId/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  // GET /api/v1/admin/clubs/:clubId/reports/revenue?from=2030-01-07&to=2030-01-09
  // -> [{ day: '2030-01-07', revenueCents: 3500, bookings: 2 }, ...] (days without revenue are absent)
  @Get('revenue')
  revenue(@Param('clubId', ParseUUIDPipe) clubId: string, @Query() query: RevenueQueryDto) {
    return this.reports.revenueByDay(clubId, query.from, query.to);
  }

  // GET /api/v1/admin/clubs/:clubId/reports/revenue/csv?from=2030-01-07&to=2030-01-09
  // -> the same rows as /revenue, as a file revenue-2030-01-07_2030-01-09.csv for Excel.
  // Headers are set AFTER the data is loaded: a 404/400 thrown above must leave as a JSON error, not as a "CSV file".
  @Get('revenue/csv')
  @ApiProduces('text/csv')
  async revenueCsv(
    @Param('clubId', ParseUUIDPipe) clubId: string,
    @Query() query: RevenueQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const rows = await this.reports.revenueByDay(clubId, query.from, query.to);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="revenue-${query.from}_${query.to}.csv"`,
    );
    return toCsv(['day', 'revenueCents', 'bookings'], rows);
  }

  // GET /api/v1/admin/clubs/:clubId/reports/tables?from=2030-01-07&to=2030-01-09
  // -> [{ number: 1, hours: 3, sharePercent: 40, place: 1 }, ...] (idle tables included with 0)
  // GET /api/v1/admin/clubs/:clubId/reports/memberships?from=2030-01-07&to=2030-01-09 (lesson 22b)
  // -> [{ day: '2030-01-07', revenueCents: 3000, invoices: 1 }, ...]: the money of paid membership invoices
  @Get('memberships')
  memberships(@Param('clubId', ParseUUIDPipe) clubId: string, @Query() query: RevenueQueryDto) {
    return this.reports.membershipRevenueByDay(clubId, query.from, query.to);
  }

  @Get('tables')
  tables(@Param('clubId', ParseUUIDPipe) clubId: string, @Query() query: RevenueQueryDto) {
    return this.reports.tableLoad(clubId, query.from, query.to);
  }
}
