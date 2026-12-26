import { MigrationInterface, QueryRunner } from 'typeorm';

export class PasswordResetEvent1797068608493 implements MigrationInterface {
  name = 'PasswordResetEvent1797068608493';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."outbox_events_type_enum" RENAME TO "outbox_events_type_enum_old"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."outbox_events_type_enum" AS ENUM('order.reserved', 'order.cancelled', 'payment.expired', 'payment.refunded', 'password.reset_requested')`,
    );
    await queryRunner.query(
      `ALTER TABLE "outbox_events" ALTER COLUMN "type" TYPE "public"."outbox_events_type_enum" USING "type"::"text"::"public"."outbox_events_type_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."outbox_events_type_enum_old"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The old type has no such value: these rows must go first (a reset link is useless after 30 minutes anyway).
    await queryRunner.query(
      `DELETE FROM "outbox_events" WHERE "type" = 'password.reset_requested'`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."outbox_events_type_enum_old" AS ENUM('order.reserved', 'order.cancelled', 'payment.expired', 'payment.refunded')`,
    );
    await queryRunner.query(
      `ALTER TABLE "outbox_events" ALTER COLUMN "type" TYPE "public"."outbox_events_type_enum_old" USING "type"::"text"::"public"."outbox_events_type_enum_old"`,
    );
    await queryRunner.query(`DROP TYPE "public"."outbox_events_type_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."outbox_events_type_enum_old" RENAME TO "outbox_events_type_enum"`,
    );
  }
}
