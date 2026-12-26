import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ApiHideProperty } from '@nestjs/swagger';
import { UserRole } from '../types/user-role.enum';

// Entity — это класс, который TypeORM превращает в таблицу.
// Один экземпляр класса = одна строка таблицы "users".
@Entity('users')
@Index(['userName'], { unique: true, where: '"deletedAt" IS NULL' })
@Index(['email'], { unique: true, where: '"deletedAt" IS NULL' })
@Index(['phone'], { unique: true, where: '"deletedAt" IS NULL' })
@Index(['googleId'], { unique: true, where: '"deletedAt" IS NULL' })
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  userName: string;

  @Column()
  firstName: string;

  @Column()
  lastName: string;

  // Тип колонки указан явно: TypeORM не умеет сам выводить тип из `string | null`.
  @Column({ type: 'varchar', nullable: true })
  email: string | null;

  // Nullable since lesson 25: an account created by "Sign in with Google" has no phone (Google does not
  // give one). Registration with a password still requires it (RegisterDto).
  @Column({ type: 'varchar', nullable: true })
  phone: string | null;

  // The Google account linked to this user: the `sub` claim of the Google ID token. Google says to
  // identify users by sub, never by email (an email can change, sub is never reused).
  @ApiHideProperty()
  @Column({ type: 'varchar', nullable: true })
  googleId: string | null;

  // When the owner proved this address (lesson 25). null = not proven. A timestamp tells WHEN too.
  @Column({ type: 'timestamptz', nullable: true })
  emailVerifiedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  phoneVerifiedAt: Date | null;

  // select: false — по умолчанию колонка НЕ попадает в SELECT.
  // Так хеш пароля не утечёт в ответ API, даже если кто-то вернёт entity целиком.
  // Когда хеш действительно нужен (логин), его запрашивают явно через addSelect.
  // Hidden from the API docs too: select: false protects queries, not the schema built from this class.
  @ApiHideProperty()
  @Column({ select: false })
  passwordHash: string;

  @Column({ type: 'enum', enum: UserRole, default: UserRole.USER })
  role: UserRole;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  // When an admin blocked the account (null = active). A timestamp also tells WHEN, a boolean would not.
  @Column({ type: 'timestamptz', nullable: true })
  blockedAt: Date | null;

  // Soft delete: softDelete() fills this column, and TypeORM then hides the row from every find.
  @DeleteDateColumn({ type: 'timestamptz' })
  deletedAt: Date | null;
}
