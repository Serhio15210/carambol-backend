import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Not, Repository } from 'typeorm';
import { PAYMENT_GATEWAY, PaymentGateway } from '@/modules/payments/payment-gateway';
import { ClubStaffService } from '@/modules/clubs/club-staff.service';
import { ClubsService } from '@/modules/clubs/clubs.service';
import { Actor } from '@/modules/users/users.service';
import { CreateMembershipPlanDto } from './dto/create-membership-plan.dto';
import { ReplaceMembershipPlanDto } from './dto/replace-membership-plan.dto';
import { MembershipPlan } from './entities/membership-plan.entity';
import { Membership } from './entities/membership.entity';
import { MembershipStatus } from './types/membership-status.enum';
import { UserRole } from '@/modules/users/types/user-role.enum';

@Injectable()
export class MembershipPlansService {
  constructor(
    @InjectRepository(MembershipPlan) private readonly plans: Repository<MembershipPlan>,
    @InjectRepository(Membership) private readonly memberships: Repository<Membership>,
    private readonly clubs: ClubsService,
    private readonly staff: ClubStaffService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  async create(
    actor: Actor,
    clubId: string,
    dto: CreateMembershipPlanDto,
  ): Promise<MembershipPlan> {
    await this.clubs.findById(clubId); // 404 for an unknown club
    await this.assertCanManage(actor, clubId);
    const plan = await this.plans.save(this.plans.create({ ...dto, clubId }));
    let planPrice: { priceId: string } | undefined;
    try {
      planPrice = await this.gateway.createPlanPrice({
        name: plan.name,
        priceCents: plan.priceCents,
        currency: this.config.getOrThrow<string>('stripe.currency'),
        idempotencyKey: plan.id,
      });
    } catch {
      await this.plans.update({ id: plan.id, archivedAt: IsNull() }, { archivedAt: new Date() });
      throw new ServiceUnavailableException('Failed to create plan price at Stripe');
    }
    await this.plans.update({ id: plan.id }, { stripePriceId: planPrice.priceId });
    return { ...plan, stripePriceId: planPrice.priceId };
  }

  // Object-level access: a role is not enough, the user must work in THIS club (admins: any club).
  // 403, not 404: clubs are public, so saying "it exists but is not yours" leaks nothing.
  private async assertCanManage(actor: Actor, clubId: string): Promise<void> {
    if (actor.role === UserRole.ADMIN || actor.role === UserRole.SUPERADMIN) {
      return;
    }
    const isStaff = await this.staff.isStaff(clubId, actor.id);
    if (!isStaff) {
      throw new ForbiddenException('Only admins and club staff can manage membership plans');
    }
  }

  // The shop window: only plans that can be bought now (not archived, already priced at Stripe).
  async findOnSale(clubId: string): Promise<MembershipPlan[]> {
    await this.clubs.findById(clubId);
    return await this.plans.find({
      where: { clubId, archivedAt: IsNull(), stripePriceId: Not(IsNull()) },
      order: { priceCents: 'ASC' },
    });
  }

  // Takes a plan off sale: archived, never deleted (memberships point at it). clubId in the condition
  // stops a manager of club A from archiving club B's plan through club A's address (404).
  // shortcut: the Stripe price stays active (only our checkout uses it); deactivate it when others can.

  // Lesson 22b: a plan taken off sale without a replacement ends its live subscriptions at the period end.
  // Stripe first, the archive mark last: after a failure (503) the plan is still on sale, so a retry
  // simply does it all again (cancel_at_period_end twice is harmless).
  async archive(actor: Actor, clubId: string, planId: string): Promise<void> {
    await this.clubs.findById(clubId);
    await this.assertCanManage(actor, clubId);
    const exist = await this.plans.existsBy({ id: planId, clubId, archivedAt: IsNull() });
    if (!exist) {
      throw new NotFoundException('No such membership plan on sale in this club');
    }
    const liveMemberships = await this.memberships.findBy({
      planId,
      status: In([MembershipStatus.ACTIVE, MembershipStatus.PAST_DUE]),
      stripeSubscriptionId: Not(IsNull()),
    });
    try {
      for (const liveMembership of liveMemberships) {
        await this.gateway.cancelSubscriptionAtPeriodEnd(liveMembership.stripeSubscriptionId || '');
      }
    } catch {
      throw new ServiceUnavailableException('Failed to cancel live subscriptions at Stripe');
    }
    const planResult = await this.plans.update(
      { id: planId, clubId, archivedAt: IsNull() },
      { archivedAt: new Date() },
    );
    if (!planResult.affected) {
      throw new NotFoundException('No such membership plan on sale in this club');
    }
  }

  // Lesson 22b step 2d: a new price for a plan. Nobody stays on an old price:
  //   1. the new VERSION (new Stripe Price + new row, the old row archived and pointing at it)
  //   2. every live subscriber moved to the new Price from their next period
  // Each part is safe to repeat, and the saved state says where a retry goes on (see the two methods).
  async replace(
    actor: Actor,
    clubId: string,
    planId: string,
    dto: ReplaceMembershipPlanDto,
  ): Promise<MembershipPlan> {
    await this.clubs.findById(clubId);
    await this.assertCanManage(actor, clubId);
    const replacement = await this.replacementFor(clubId, planId, dto);
    await this.moveSubscribers(planId, replacement);
    return replacement;
  }

  // Lesson 22b step 2d-1: the new version of the plan, or the one made by an earlier try.
  //   1. the plan with this id IN THIS CLUB (archived ones too); none -> 404
  //   2. archived AND replacedById set -> a retry after a 503: return the replacement, nothing else to do
  //   3. archived without a replacement (taken off sale) -> 404
  //   4. Stripe first: gateway.createPlanPrice({ name, priceCents: dto.priceCents, currency,
  //      idempotencyKey: `replace:${plan.id}:${dto.priceCents}` }); a failure -> 503 (nothing changed here)
  //   5. ONE transaction (this.dataSource.transaction, manager - not this.plans):
  //      - archive the old row, only if still on sale (archivedAt IS NULL); 0 rows -> 409 (replaced or
  //        archived by someone else at this very moment)
  //      - insert the new version: clubId, name, dto.priceCents, dto.discountPercent, stripePriceId
  //        (in this order: the partial UNIQUE (clubId, name) allows one LIVE "Gold" only)
  //      - old.replacedById = the new id
  //   6. return the new version
  private async replacementFor(
    clubId: string,
    planId: string,
    dto: ReplaceMembershipPlanDto,
  ): Promise<MembershipPlan> {
    const plan = await this.plans.findOneBy({ id: planId, clubId });
    if (!plan) {
      throw new NotFoundException('No such membership plan on sale in this club');
    }
    if (plan.archivedAt) {
      if (plan.replacedById) {
        return await this.plans.findOneByOrFail({ id: plan.replacedById });
      }
      throw new NotFoundException('No such membership plan on sale in this club');
    }
    let price: { priceId: string };
    try {
      price = await this.gateway.createPlanPrice({
        name: plan.name,
        priceCents: dto.priceCents,
        currency: this.config.getOrThrow<string>('stripe.currency'),
        idempotencyKey: `replace:${plan.id}:${dto.priceCents}`,
      });
    } catch {
      throw new ServiceUnavailableException('Failed to create plan price at Stripe');
    }
    return await this.dataSource.transaction(async (manager) => {
      const oldResult = await manager.update(
        MembershipPlan,
        { id: planId, clubId, archivedAt: IsNull() },
        { archivedAt: new Date() },
      );
      if (!oldResult.affected) {
        throw new ConflictException('Membership plan was replaced or archived by someone else');
      }
      const newPlan = manager.create(MembershipPlan, {
        clubId,
        name: plan.name,
        priceCents: dto.priceCents,
        discountPercent: dto.discountPercent,
        stripePriceId: price.priceId,
      });
      const savedNewPlan = await manager.save(newPlan);
      await manager.update(MembershipPlan, { id: planId }, { replacedById: savedNewPlan.id });
      return savedNewPlan;
    });
  }

  // Lesson 22b step 2d-2: every live subscriber of the old version moves to the new Price.
  //   live = ACTIVE or PAST_DUE, with a stripeSubscriptionId (like archive() in step 1)
  //   for each: Stripe first - gateway.changeSubscriptionPrice(stripeSubscriptionId, newPlan.stripePriceId),
  //             then OUR row - planId old -> new (conditional on planId = old)
  //   any Stripe failure -> 503; the moved ones are no longer found by planId = old, so the retry
  //   (the same request) sends only the rest.
  //   shortcut: a checkout page opened before the change and paid after it still subscribes at the old
  //   price (its membership is pending, no subscription to move yet); a later replace or a sweep fixes it.
  private async moveSubscribers(oldPlanId: string, newPlan: MembershipPlan): Promise<void> {
    const memberships = await this.memberships.findBy({
      planId: oldPlanId,
      status: In([MembershipStatus.ACTIVE, MembershipStatus.PAST_DUE]),
      stripeSubscriptionId: Not(IsNull()),
    });
    if (memberships.length === 0) {
      return;
    }
    for (const membership of memberships) {
      try {
        await this.gateway.changeSubscriptionPrice(
          membership.stripeSubscriptionId || '',
          newPlan.stripePriceId || '',
        );
      } catch {
        throw new ServiceUnavailableException('Failed to move live subscriptions at Stripe');
      }
      await this.memberships.update(
        { id: membership.id, planId: oldPlanId },
        { planId: newPlan.id },
      );
    }
  }
}
