import { PickType } from '@nestjs/swagger';
import { CreateMembershipPlanDto } from './create-membership-plan.dto';

// A new price (and discount) for a plan: the same rules as when it was created. The name stays.
export class ReplaceMembershipPlanDto extends PickType(CreateMembershipPlanDto, [
  'priceCents',
  'discountPercent',
] as const) {}
