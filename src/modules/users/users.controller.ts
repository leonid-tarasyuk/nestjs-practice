import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiInternalServerErrorResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiAuth } from '../../common/decorators/api-auth.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { ErrorResponseDto } from '../../common/filters/error-response.dto';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { PaginatedDto } from '../../common/pagination/paginated';
import { Order } from '../orders/entities/order.entity';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UsersQueryDto } from './dto/users-query.dto';
import { User } from './entities/user.entity';
import { UsersService } from './users.service';
import { CredentialsThrottle } from '../../common/throttling/throttling';

@ApiTags('Users')
@ApiAuth()
@ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'Missing or invalid token' })
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get own profile' })
  @ApiOkResponse({ type: User })
  getMe(@CurrentUser('id') userId: string) {
    return this.usersService.getById(userId);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update own first/last name' })
  @ApiOkResponse({ type: User })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: 'Validation failed' })
  updateMe(@CurrentUser('id') userId: string, @Body() dto: UpdateProfileDto) {
    return this.usersService.updateProfile(userId, dto);
  }

  @Patch('me/password')
  @HttpCode(HttpStatus.NO_CONTENT)
  // Brute-force protection for the current password: 10/min per user (see common/throttling).
  @CredentialsThrottle()
  @ApiOperation({
    summary: 'Change own password',
    description:
      'Revokes every session: the refresh token and all access tokens issued so far, ' +
      'including the one used for this request. Log in again with the new password.',
  })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'Validation failed, wrong current password, or new password equals the current one',
  })
  changePassword(@CurrentUser('id') userId: string, @Body() dto: ChangePasswordDto) {
    return this.usersService.changePassword(userId, dto);
  }

  @Delete('me')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete own account',
    description: 'Soft-deletes the account (orders are kept) and deletes the Cognito user.',
  })
  @ApiNoContentResponse()
  @ApiInternalServerErrorResponse({
    type: ErrorResponseDto,
    description: 'The identity provider failed; all changes have been rolled back',
  })
  deleteMe(@CurrentUser('id') userId: string) {
    return this.usersService.remove(userId);
  }

  @Get()
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: '[Admin] List users with pagination and search by name' })
  @ApiOkResponse({ type: PaginatedDto(User) })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  findAll(@Query() query: UsersQueryDto) {
    return this.usersService.findAll(query);
  }

  @Get(':id')
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: '[Admin] Get user by id' })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: 'id is not a UUID' })
  @ApiOkResponse({ type: User })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.getById(id);
  }

  @Get(':id/orders')
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: "[Admin] List a user's orders",
    description: 'Works for deleted accounts too: their order history is kept.',
  })
  @ApiOkResponse({ type: PaginatedDto(Order) })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  findUserOrders(@Param('id', ParseUUIDPipe) id: string, @Query() query: PaginationQueryDto) {
    return this.usersService.findOrders(id, query);
  }
}
