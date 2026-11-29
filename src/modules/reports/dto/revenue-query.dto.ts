import { IsDateString, Matches } from 'class-validator';

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

// A period of LOCAL days of the club, both ends included: ?from=2030-01-07&to=2030-01-09.
// Plain dates, no time and no offset: "a day" means the club's own calendar day.
export class RevenueQueryDto {
  @IsDateString({ strict: true })
  @Matches(LOCAL_DATE, { message: 'from must be a date like 2030-01-07' })
  from: string;

  @IsDateString({ strict: true })
  @Matches(LOCAL_DATE, { message: 'to must be a date like 2030-01-09' })
  to: string;
}
