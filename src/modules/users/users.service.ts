import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository, IsNull } from 'typeorm';
import { paginate, PaginatedResponse } from '@/common/types/paginated-response.type';
import { hashPassword } from '@/common/security/password';
import { AuditService } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/types/audit-action.enum';
import { User } from './entities/user.entity';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { GetUsersQueryDto } from './dto/get-users-query.dto';
import { CreateUserByAdminDto } from './dto/create-user-by-admin.dto';
import { ROLE_RANK, UserRole } from './types/user-role.enum';
import { PublicUser, toPublicUser } from './types/public-user.type';
import { randomBytes } from 'crypto';
import { compare } from 'bcryptjs';

export type CreateUserInput = {
  userName: string;
  firstName: string;
  lastName: string;
  email?: string | null;
  phone?: string | null;
  passwordHash: string;
  role?: UserRole;
  // Sign in with Google (lesson 25)
  googleId?: string;
  emailVerifiedAt?: Date | null;
};

// Who performs an admin operation. RequestUser (from Auth) fits this shape,
// but Users does not import Auth types: the dependency goes Auth → Users, not back.
export type Actor = Pick<User, 'id' | 'role'>;

// Сервис — это бизнес-логика модуля. Контроллер только принимает HTTP-запрос
// и передаёт данные сюда, а сервис решает, что с ними делать.
// UsersService — публичный API модуля Users: другие модули (например, Auth)
// работают с пользователями только через него, а не лезут в таблицу напрямую.
@Injectable()
export class UsersService {
  constructor(
    // Repository<User> — готовый от TypeORM объект с методами find/save/delete
    // для таблицы users. Nest создаёт его и передаёт в конструктор (Dependency Injection).
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    private readonly audit: AuditService,
  ) {}

  // Returns null when the user does not exist (used by JwtStrategy on every request).
  // Soft-deleted users are never found: TypeORM adds "deletedAt IS NULL" automatically.
  // Sign in with Google (lesson 25).
  findOneByGoogleId(googleId: string): Promise<User | null> {
    return this.usersRepository.findOneBy({ googleId });
  }

  findOneByEmail(email: string): Promise<User | null> {
    return this.usersRepository.findOneBy({ email: email.toLowerCase() });
  }

  async linkGoogle(id: string, googleId: string): Promise<void> {
    await this.usersRepository.update({ id }, { googleId });
  }

  // Login by SMS (lesson 25). Soft-deleted users are hidden by TypeORM, as everywhere.
  findOneByPhone(phone: string): Promise<User | null> {
    return this.usersRepository.findOneBy({ phone });
  }

  findOneById(id: string): Promise<User | null> {
    return this.usersRepository.findOneBy({ id });
  }

  async findById(id: string): Promise<User> {
    const user = await this.findOneById(id);
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }

  // Ищем по email, userName или телефону. Это единственный метод,
  // который возвращает passwordHash: он нужен модулю Auth для проверки пароля.
  findByLoginWithPassword(login: string): Promise<User | null> {
    return this.usersRepository
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.email = :login OR user.userName = :login OR user.phone = :login', { login })
      .getOne();
  }

  // Lesson 25. Conditional: the first confirmation sets the moment, a repeated one keeps it.
  async markEmailVerified(id: string): Promise<void> {
    await this.usersRepository.update(
      { id, emailVerifiedAt: IsNull() },
      { emailVerifiedAt: new Date() },
    );
  }

  async markPhoneVerified(id: string): Promise<void> {
    await this.usersRepository.update(
      { id, phoneVerifiedAt: IsNull() },
      { phoneVerifiedAt: new Date() },
    );
  }

  // A new password (lesson 25, password reset). The caller hashes it.
  async updatePasswordHash(id: string, passwordHash: string): Promise<void> {
    await this.usersRepository.update({ id }, { passwordHash });
  }

  // Заранее проверять уникальность email/phone не нужно: это гарантирует
  // UNIQUE-индекс в БД, а фильтр ошибок превратит нарушение в 409.
  create(input: CreateUserInput): Promise<User> {
    const user = this.usersRepository.create(input);
    return this.usersRepository.save(user);
  }

  async updateProfile(id: string, data: UpdateProfileDto): Promise<User> {
    const user = await this.findById(id);
    this.usersRepository.merge(user, data);
    return this.usersRepository.save(user);
  }

  // ---------- admin operations: each one checks the role hierarchy and leaves an audit entry ----------

  // Returns a PUBLIC user: the freshly saved entity still holds passwordHash in memory,
  // and select: false only protects rows that are read from the database.
  async createByAdmin(actor: Actor, dto: CreateUserByAdminDto): Promise<PublicUser> {
    // Granting a role = managing someone with that role: an admin creates only users.
    this.assertCanManage(actor, dto.role ?? UserRole.USER);
    const { password, ...profile } = dto;
    const user = await this.create({ ...profile, passwordHash: await hashPassword(password) });
    await this.audit.record(actor.id, AuditAction.UserCreate, user.id, { role: user.role });
    return toPublicUser(user);
  }

  async updateByAdmin(actor: Actor, id: string, data: UpdateProfileDto): Promise<User> {
    const user = await this.findById(id);
    this.assertCanManage(actor, user.role);
    this.usersRepository.merge(user, data);
    const saved = await this.usersRepository.save(user);
    await this.audit.record(actor.id, AuditAction.UserUpdate, id, { fields: Object.keys(data) });
    return saved;
  }

  async updateRole(actor: Actor, id: string, role: UserRole): Promise<User> {
    const user = await this.findById(id);
    this.assertCanManage(actor, user.role); // may I manage this person?
    this.assertCanManage(actor, role); // may I grant this role?
    const previousRole = user.role;
    user.role = role;
    const saved = await this.usersRepository.save(user);
    await this.audit.record(actor.id, AuditAction.UserRoleChange, id, {
      from: previousRole,
      to: role,
    });
    return saved;
  }

  async setBlocked(actor: Actor, targetId: string, blocked: boolean): Promise<User> {
    const user = await this.findById(targetId);
    this.assertCanManage(actor, user.role);

    const isBlocked = user.blockedAt !== null;
    if (isBlocked === blocked) {
      throw new ConflictException(`User is already ${blocked ? 'blocked' : 'unblocked'}`);
    }
    user.blockedAt = blocked ? new Date() : null;
    const updateUser = await this.usersRepository.save(user);
    await this.audit.record(
      actor.id,
      blocked ? AuditAction.UserBlock : AuditAction.UserUnblock,
      targetId,
      { blocked },
    );
    return updateUser;
  }

  async softDelete(actor: Actor, id: string): Promise<void> {
    const user = await this.findById(id);
    this.assertCanManage(actor, user.role);
    await this.erase(id);
    await this.audit.record(actor.id, AuditAction.UserDelete, id);
  }

  // DELETE /users/me (lesson 27): the person erases their own account, confirmed with the password.
  async deleteMe(userId: string, password: string): Promise<void> {
    // Checked before bcrypt: an admin is removed by another admin, and a stolen admin token cannot even
    // try passwords here. Wrong password: 403, not 401 (the token is fine, 401 would log the user out).
    const user = await this.findById(userId);
    if (user.role === UserRole.ADMIN || user.role === UserRole.SUPERADMIN) {
      throw new ForbiddenException('Admins and superadmins cannot delete their own accounts');
    }
    const userData = await this.findByLoginWithPassword(user.userName);
    if (!userData || !(await compare(password, userData.passwordHash))) {
      throw new ForbiddenException('Invalid password');
    }
    await this.erase(userId);
    await this.audit.record(userId, AuditAction.UserDelete, userId);
  }

  // Shared by the admin delete and the self delete.
  private async erase(id: string): Promise<void> {
    // Erase, not only hide (lesson 27): the row and its id stay for orders, payments and the audit log,
    // everything that says who it was goes. One conditional UPDATE: two admins at once, the second gets 404.
    const updated = await this.usersRepository.update(
      { id, deletedAt: IsNull() },
      {
        email: null,
        phone: null,
        googleId: null,
        emailVerifiedAt: null,
        phoneVerifiedAt: null,
        userName: `deleted-${id}`,
        firstName: 'Deleted',
        lastName: 'User',
        passwordHash: await hashPassword(randomBytes(32).toString('hex')),
        deletedAt: new Date(),
      },
    );
    if (updated.affected === 0) {
      throw new NotFoundException('User not found or already deleted');
    }
  }

  async findAll(query: GetUsersQueryDto): Promise<PaginatedResponse<User>> {
    const { page, limit, search } = query;

    const qb = this.usersRepository
      .createQueryBuilder('user')
      .orderBy('user.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (search) {
      // :search — параметр запроса. TypeORM подставит значение безопасно,
      // поэтому SQL-инъекция невозможна (никогда не склеивай SQL строками!).
      qb.andWhere(
        new Brackets((where) => {
          where
            .where('user.userName ILIKE :search')
            .orWhere('user.email ILIKE :search')
            .orWhere('user.phone ILIKE :search')
            .orWhere('user.firstName ILIKE :search')
            .orWhere('user.lastName ILIKE :search');
        }),
        { search: `%${search}%` },
      );
    }

    const [users, total] = await qb.getManyAndCount();
    return paginate(users, total, page, limit);
  }

  // Role hierarchy: manage only strictly lower ranks. Equal rank is denied, which also covers acting on yourself.
  private assertCanManage(actor: Actor, targetRole: UserRole): void {
    if (ROLE_RANK[actor.role] <= ROLE_RANK[targetRole]) {
      throw new ForbiddenException('You cannot manage this user');
    }
  }
}
