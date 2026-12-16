import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { DataSource, Repository } from 'typeorm';
import { Role } from '../../common/enums/role.enum';
import { paginate, Paginated } from '../../common/pagination/paginated';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { CartItem } from '../cart/entities/cart-item.entity';
import { NotificationService } from '../notifications/notification.service';
import { Order } from '../orders/entities/order.entity';
import { OrdersService } from '../orders/orders.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UsersQueryDto } from './dto/users-query.dto';
import { User } from './entities/user.entity';

export const PASSWORD_SALT_ROUNDS = 10;

export interface CreateUserData {
  email: string;
  passwordHash: string;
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
  ) {}

  findByEmail(email: string): Promise<User | null> {
    return this.users.findOne({ where: { email: email.toLowerCase() } });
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

  /**
   * Compare-and-set: replaces the refresh token hash only if `oldHash` is still stored.
   * Returns false if a concurrent refresh (or logout) got there first.
   */
  async rotateRefreshTokenHash(userId: string, oldHash: string, newHash: string): Promise<boolean> {
    const result = await this.users.update(
      { id: userId, refreshTokenHash: oldHash },
      { refreshTokenHash: newHash },
    );
    return result.affected === 1;
  }

  /** Logs the user out everywhere: clears the refresh token and invalidates access tokens. */
  async revokeSessions(userId: string): Promise<void> {
    await this.users.update(
      { id: userId },
      { refreshTokenHash: null, tokenVersion: () => '"token_version" + 1' },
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

  async changePassword(id: string, dto: ChangePasswordDto): Promise<void> {
    const user = await this.getById(id);
    const matches = await bcrypt.compare(dto.currentPassword, user.passwordHash);
    // 400, not 401: clients treat 401 as an expired session and log the user out.
    if (!matches) throw new BadRequestException('Current password is incorrect');
    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException('New password must differ from the current one');
    }

    // One UPDATE with an SQL increment: revokes every session (refresh token and all access
    // tokens) without losing a concurrent logout's increment.
    await this.users.update(
      { id },
      {
        passwordHash: await bcrypt.hash(dto.newPassword, PASSWORD_SALT_ROUNDS),
        refreshTokenHash: null,
        tokenVersion: () => '"token_version" + 1',
      },
    );
    this.logger.log(`User ${id} changed password`);
  }

  /** Soft-deletes the account; orders stay for history and analytics. */
  async remove(id: string): Promise<void> {
    const user = await this.getById(id);

    await this.dataSource.transaction(async (manager) => {
      await manager.delete(CartItem, { userId: id });
      await manager.update(User, { id }, { refreshTokenHash: null });
      await manager.softDelete(User, { id });
    });

    this.logger.log(`User ${id} deleted their account`);
    this.notifications.notify({ type: 'user.deleted', to: user.email, firstName: user.firstName });
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
