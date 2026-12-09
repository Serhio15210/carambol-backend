import { MigrationInterface, QueryRunner } from 'typeorm';

export class PlanReplacedBy1796466827050 implements MigrationInterface {
  name = 'PlanReplacedBy1796466827050';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "membership_plans" ADD "replacedById" uuid`);
    await queryRunner.query(
      `ALTER TABLE "membership_plans" ADD CONSTRAINT "FK_b0c27ca60c6b26b288a63e8b1ad" FOREIGN KEY ("replacedById") REFERENCES "membership_plans"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "membership_plans" DROP CONSTRAINT "FK_b0c27ca60c6b26b288a63e8b1ad"`,
    );
    await queryRunner.query(`ALTER TABLE "membership_plans" DROP COLUMN "replacedById"`);
  }
}
