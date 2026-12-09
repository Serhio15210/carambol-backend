import { MigrationInterface, QueryRunner } from 'typeorm';

export class MembershipInvoices1796464102183 implements MigrationInterface {
  name = 'MembershipInvoices1796464102183';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "membership_invoices" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "stripeInvoiceId" character varying NOT NULL, "membershipId" uuid NOT NULL, "planId" uuid, "amountCents" integer NOT NULL, "periodStart" TIMESTAMP WITH TIME ZONE NOT NULL, "periodEnd" TIMESTAMP WITH TIME ZONE NOT NULL, "paidAt" TIMESTAMP WITH TIME ZONE NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_53be21692b6449062317b374b63" UNIQUE ("stripeInvoiceId"), CONSTRAINT "CHK_membership_invoices_date_range" CHECK ("periodEnd" > "periodStart"), CONSTRAINT "CHK_membership_invoices_amount_non_negative" CHECK ("amountCents" >= 0), CONSTRAINT "PK_14eef25219328b049b31969d2fc" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "membership_invoices" ADD CONSTRAINT "FK_6f2cab6e2ddeb8a5d686f9d3639" FOREIGN KEY ("membershipId") REFERENCES "memberships"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "membership_invoices" ADD CONSTRAINT "FK_102b3ec9253cc75c3b5316a1435" FOREIGN KEY ("planId") REFERENCES "membership_plans"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "membership_invoices" DROP CONSTRAINT "FK_102b3ec9253cc75c3b5316a1435"`,
    );
    await queryRunner.query(
      `ALTER TABLE "membership_invoices" DROP CONSTRAINT "FK_6f2cab6e2ddeb8a5d686f9d3639"`,
    );
    await queryRunner.query(`DROP TABLE "membership_invoices"`);
  }
}
