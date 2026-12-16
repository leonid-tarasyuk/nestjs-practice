import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Role } from '../../common/enums/role.enum';
import { paginate, Paginated } from '../../common/pagination/paginated';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { CartItem } from '../cart/entities/cart-item.entity';
import { CognitoService } from '../cognito/cognito.service';
import { NotificationService } from '../notifications/notification.service';
import { Order } from '../orders/entities/order.entity';
import { OrdersService } from '../orders/orders.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UsersQueryDto } from './dto/users-query.dto';
import { User } from './entities/user.entity';

export interface CreateUserData {
  email: string;
  cognitoSub: string;
  firstName: string;
  lastName: string;
  role?: Role;
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationService,
    private readonly ordersService: OrdersService,
    private readonly cognito: CognitoService,
  ) {}

  findByEmail(email: string): Promise<User | null> {
    return this.users.findOne({ where: { email: email.toLowerCase() } });
  }

  findByCognitoSub(sub: string): Promise<User | null> {
    return this.users.findOne({ where: { cognitoSub: sub } });
  }

  /** The active user whose current session holds this refresh token (SHA-256 hash). */
  findByRefreshTokenHash(hash: string): Promise<User | null> {
    return this.users.findOne({ where: { refreshTokenHash: hash } });
  }

  findById(id: string): Promise<User | null> {
    return this.users.findOne({ where: { id } });
  }

  async getById(id: string): Promise<User> {
    const user = await this.findById(id);
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  /**
   * Orders of a user, for admins. Soft-deleted accounts are included: their order history is
   * kept, so only a user that never existed is a 404.
   */
  async findOrders(id: string, query: PaginationQueryDto): Promise<Paginated<Order>> {
    const user = await this.users.findOne({ where: { id }, withDeleted: true });
    if (!user) throw new NotFoundException('User not found');
    return this.ordersService.findAll(query, { userId: id });
  }

  create(data: CreateUserData): Promise<User> {
    return this.users.save(this.users.create({ ...data, email: data.email.toLowerCase() }));
  }

  async setRefreshTokenHash(userId: string, hash: string | null): Promise<void> {
    await this.users.update({ id: userId }, { refreshTokenHash: hash });
  }

  async setCognitoSub(userId: string, sub: string): Promise<void> {
    await this.users.update({ id: userId }, { cognitoSub: sub });
  }

  /**
   * Logs the user out everywhere: the refresh token stops working and access tokens signed in
   * up to now are rejected (see isSessionRevoked).
   */
  async revokeSessions(userId: string): Promise<void> {
    await this.users.update(
      { id: userId },
      { refreshTokenHash: null, sessionsRevokedAt: new Date() },
    );
  }

  async findAll(query: UsersQueryDto): Promise<Paginated<User>> {
    const qb = this.users
      .createQueryBuilder('u')
      .orderBy('u.createdAt', 'DESC')
      .skip(query.skip)
      .take(query.limit);

    if (query.search) {
      // Each word must match the first or last name, so "john doe" and "doe john" both work.
      query.search
        .split(/\s+/)
        .filter(Boolean)
        .forEach((word, i) => {
          qb.andWhere(`(u.firstName ILIKE :w${i} OR u.lastName ILIKE :w${i})`, {
            [`w${i}`]: `%${escapeLike(word)}%`,
          });
        });
    }

    const [items, total] = await qb.getManyAndCount();
    return paginate(items, total, query.page, query.limit);
  }

  async updateProfile(id: string, dto: UpdateProfileDto): Promise<User> {
    const user = await this.getById(id);
    Object.assign(user, dto);
    const saved = await this.users.save(user);
    this.logger.log(`User ${id} updated profile`);
    return saved;
  }

  /** Logs the user out everywhere and changes the password in Cognito. */
  async changePassword(id: string, dto: ChangePasswordDto): Promise<void> {
    const user = await this.getById(id);
    // 400, not 401: clients treat 401 as an expired session and log the user out.
    if (!(await this.cognito.checkPassword(user.email, dto.currentPassword))) {
      throw new BadRequestException('Current password is incorrect');
    }
    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException('New password must differ from the current one');
    }

    // Sessions first: if the password change then fails, the user only has to log in again;
    // the other order could leave old tokens valid next to the new password.
    await this.revokeSessions(id);
    await this.cognito.setPassword(user.email, dto.newPassword);
    this.logger.log(`User ${id} changed password`);
  }

  /**
   * Soft-deletes the account and deletes it from Cognito in one transaction; orders stay for
   * history and analytics. Cognito goes last: if it fails, every DB change is rolled back.
   * Known limit: if COMMIT itself fails after that, the DB account stays without its Cognito
   * user (it can no longer log in). See README, Design notes.
   */
  async remove(id: string): Promise<void> {
    const user = await this.getById(id);

    await this.dataSource.transaction(async (manager) => {
      await manager.delete(CartItem, { userId: id });
      await manager.update(User, { id }, { refreshTokenHash: null });
      await manager.softDelete(User, { id });
      try {
        await this.cognito.deleteUser(user.email);
      } catch (err) {
        this.logger.error(
          `Cognito user of ${id} could not be deleted, rolling back: ${(err as Error).message}`,
        );
        throw new InternalServerErrorException(
          'Account could not be deleted; all changes have been rolled back',
        );
      }
    });

    this.logger.log(`User ${id} deleted their account`);
    this.notifications.notify({ type: 'user.deleted', to: user.email, firstName: user.firstName });
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
