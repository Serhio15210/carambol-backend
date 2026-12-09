// One row per PAID Stripe invoice of a membership: the fact "this much money came for this month".
// Never updated: revenue reports sum the rows, and the booking discount comes from the plan version that
// was actually paid for, not from the plan the membership is moved to for the next period.
import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Membership } from './membership.entity';
import { MembershipPlan } from './membership-plan.entity';

@Entity('membership_invoices')
@Check('CHK_membership_invoices_amount_non_negative', '"amountCents" >= 0')
@Check('CHK_membership_invoices_date_range', '"periodEnd" > "periodStart"')
export class MembershipInvoice {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', unique: true })
  stripeInvoiceId: string;

  @Column({ type: 'uuid', nullable: false })
  membershipId: string;
  // null: the paid Price is none of our plan versions (e.g. a lesson 20 subscription). The money still counts.
  @Column({ type: 'uuid', nullable: true })
  planId: string | null;
  @ManyToOne(() => Membership, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'membershipId' })
  membership: Membership;

  @ManyToOne(() => MembershipPlan, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'planId' })
  plan: MembershipPlan | null;

  @Column({ type: 'int', nullable: false })
  amountCents: number;

  @Column({ type: 'timestamptz', nullable: false })
  periodStart: Date;

  @Column({ type: 'timestamptz', nullable: false })
  periodEnd: Date;

  @Column({ type: 'timestamptz', nullable: false })
  paidAt: Date;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
