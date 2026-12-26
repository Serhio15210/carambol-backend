import { MigrationInterface, QueryRunner } from 'typeorm';

export class GoogleAccounts1797084357446 implements MigrationInterface {
  name = 'GoogleAccounts1797084357446';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" ADD "googleId" character varying`);
    await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "phone" DROP NOT NULL`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_b4473d155d68d91cb7e4cc6b92" ON "users" ("googleId") WHERE "deletedAt" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."IDX_b4473d155d68d91cb7e4cc6b92"`);
    // Fails while accounts without a phone exist (Google sign-ups): give them a phone or delete them first.
    await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "phone" SET NOT NULL`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "googleId"`);
  }
}
