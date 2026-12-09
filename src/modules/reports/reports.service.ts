import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ClubsService } from '@/modules/clubs/clubs.service';

// One row of the revenue report: a LOCAL day of the club, the money kept, the number of bookings.
export type RevenueDay = { day: string; revenueCents: number; bookings: number };

// One row of the membership revenue report (lesson 22b): a LOCAL day, the money of the invoices paid that day.
export type MembershipRevenueDay = { day: string; revenueCents: number; invoices: number };

// One row of the table load report: every table of the club, idle ones included (hours 0).
export type TableLoad = { number: number; hours: number; sharePercent: number; place: number };

// shortcut: a read-only reporting module reads the tables of other modules (orders, tables, rooms, clubs)
// with plain SQL instead of asking their services: a report needs one JOIN, not N calls. Move it to a
// read replica or a separate store (lesson 30) when reports start to slow the bookings down.
@Injectable()
export class ReportsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly clubs: ClubsService,
  ) {}

  async revenueByDay(clubId: string, from: string, to: string): Promise<RevenueDay[]> {
    await this.clubs.findById(clubId); // 404 for an unknown club, not an empty report
    if (from > to) {
      throw new BadRequestException('from must not be after to');
    }
    return this.queryRevenue(clubId, from, to);
  }

  async membershipRevenueByDay(
    clubId: string,
    from: string,
    to: string,
  ): Promise<MembershipRevenueDay[]> {
    await this.clubs.findById(clubId);
    if (from > to) {
      throw new BadRequestException('from must not be after to');
    }
    return this.queryMembershipRevenue(clubId, from, to);
  }

  // Lesson 22b: the money of paid membership invoices per LOCAL day of the club.
  //   membership_invoices i -> memberships m (i."membershipId") -> clubs c (m."clubId"), only club $1
  //   the day = i."paidAt" in the club's time zone, between $2 and $3 (both included, like queryRevenue)
  //   columns: day (as text), revenue_cents = SUM("amountCents"), invoices = COUNT(*); ordered by day
  //   Map the strings of the driver to numbers, like queryRevenue does.
  //   shortcut: memberships bought before plans existed have no clubId and are in no club's report.
  private async queryMembershipRevenue(
    clubId: string,
    from: string,
    to: string,
  ): Promise<MembershipRevenueDay[]> {
    const query = `SELECT (o."paidAt" AT TIME ZONE c.timezone) ::date::text AS day,
                    SUM(o."amountCents") AS revenue_cents,COUNT(*) AS invoices
                   FROM membership_invoices o
                       JOIN memberships t
                   ON t.id = o."membershipId"
                       JOIN clubs c ON c.id = t."clubId"
                     AND c.id = $1
                     AND (o."paidAt" AT TIME ZONE c.timezone)::date BETWEEN $2 AND $3
                   GROUP BY day
                   ORDER BY day`;
    const result: {
      day: string;
      revenue_cents: string;
      invoices: string;
    }[] = await this.dataSource.query(query, [clubId, from, to]);
    return result.map((row) => ({
      day: row.day,
      revenueCents: Number(row.revenue_cents),
      invoices: Number(row.invoices),
    }));
  }

  async tableLoad(clubId: string, from: string, to: string): Promise<TableLoad[]> {
    await this.clubs.findById(clubId);
    if (from > to) {
      throw new BadRequestException('from must not be after to');
    }
    return this.queryTableLoad(clubId, from, to);
  }

  // Load of EVERY table of the club for a period of LOCAL days ($2..$3): LEFT JOIN keeps idle tables,
  // COALESCE makes their hours 0, NULLIF avoids a division by zero when nobody booked anything,
  // the second sort key keeps ties in a stable order. The driver gives numeric and bigint as strings.
  private async queryTableLoad(clubId: string, from: string, to: string): Promise<TableLoad[]> {
    const query = `WITH per_table as (SELECT t.number                                                    AS number,
                          COALESCE(SUM(EXTRACT(EPOCH FROM (o."endsAt" - o."startsAt")) / 3600),0) AS hours

                   FROM billiard_tables t
                            JOIN rooms r ON r.id = t."roomId"
                            JOIN clubs c ON c.id = r."clubId" AND c.id = $1
                            LEFT JOIN orders o
                                      ON t.id = o."tableId" AND o.status IN ('reserved', 'finished')
                                          AND (o."startsAt" AT TIME ZONE c.timezone)::date BETWEEN $2 AND $3
                   GROUP BY number)
SELECT number,
       hours,
       COALESCE(ROUND(100 * hours /
                             NULLIF(SUM(hours) OVER (),0), 1),0) AS share_pct,
       RANK()                          OVER (ORDER BY hours DESC) as place FROM per_table

ORDER BY hours DESC, number;`;
    const result: {
      number: number;
      hours: string;
      share_pct: string;
      place: number;
    }[] = await this.dataSource.query(query, [clubId, from, to]);
    return result.map((row) => ({
      number: row.number,
      hours: Number(row.hours),
      sharePercent: Number(row.share_pct),
      place: Number(row.place),
    }));
  }

  // Revenue per LOCAL day of the club. Values go as $1..$3, never into the SQL text (SQL injection).
  // The driver gives bigint as a string and a date as a JS Date in the server time zone: hence
  // ::text for the day and Number() for the sums.
  private async queryRevenue(clubId: string, from: string, to: string): Promise<RevenueDay[]> {
    const query = `SELECT (o."startsAt" AT TIME ZONE c.timezone) ::date::text AS day,
                    SUM(o."priceCents") AS revenue_cents,COUNT(*) AS bookings
                   FROM orders o
                       JOIN billiard_tables t
                   ON t.id = o."tableId"
                       JOIN rooms r ON r.id = t."roomId"
                       JOIN clubs c ON c.id = r."clubId"
                   WHERE o.status IN ('reserved'
                       , 'finished')
                     AND c.id = $1
                     AND (o."startsAt" AT TIME ZONE c.timezone)::date BETWEEN $2 AND $3
                   GROUP BY day
                   ORDER BY day`;
    const result: {
      day: string;
      revenue_cents: string;
      bookings: string;
    }[] = await this.dataSource.query(query, [clubId, from, to]);
    return result.map((row) => ({
      day: row.day,
      revenueCents: Number(row.revenue_cents),
      bookings: Number(row.bookings),
    }));
  }
}
