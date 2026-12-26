import { MigrationInterface, QueryRunner } from 'typeorm';

export class TableMedia1798284166284 implements MigrationInterface {
  name = 'TableMedia1798284166284';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."table_media_status_enum" AS ENUM('pending', 'ready', 'deleting')`,
    );
    await queryRunner.query(
      `CREATE TABLE "table_media" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tableId" uuid NOT NULL, "key" character varying NOT NULL, "contentType" character varying NOT NULL, "status" "public"."table_media_status_enum" NOT NULL DEFAULT 'pending', "width" integer, "height" integer, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_26198f34180a038b4955bdf4c3b" UNIQUE ("key"), CONSTRAINT "PK_0d444e8659587d8e0f214b8843b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_d78d6781d72dc7e84cbfc4a165" ON "table_media" ("tableId") `,
    );
    await queryRunner.query(
      `ALTER TABLE "table_media" ADD CONSTRAINT "FK_d78d6781d72dc7e84cbfc4a1654" FOREIGN KEY ("tableId") REFERENCES "billiard_tables"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "table_media" DROP CONSTRAINT "FK_d78d6781d72dc7e84cbfc4a1654"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_d78d6781d72dc7e84cbfc4a165"`);
    await queryRunner.query(`DROP TABLE "table_media"`);
    await queryRunner.query(`DROP TYPE "public"."table_media_status_enum"`);
  }
}
