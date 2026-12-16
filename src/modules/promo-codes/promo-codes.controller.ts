import { Body, Controller, Get, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiAuth } from '../../common/decorators/api-auth.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { ErrorResponseDto } from '../../common/filters/error-response.dto';
import { CreatePromoCodeDto } from './dto/create-promo-code.dto';
import { PromoCode } from './entities/promo-code.entity';
import { PromoCodesService } from './promo-codes.service';

@ApiTags('Promo codes')
@ApiAuth()
@Roles(Role.ADMIN)
@ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'Missing or invalid token' })
@ApiForbiddenResponse({ type: ErrorResponseDto, description: 'Admins only' })
@Controller('promo-codes')
export class PromoCodesController {
  constructor(private readonly promoCodesService: PromoCodesService) {}

  @Post()
  @ApiOperation({ summary: '[Admin] Create a time-limited promo code' })
  @ApiCreatedResponse({ type: PromoCode })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiConflictResponse({ type: ErrorResponseDto, description: 'Code already exists' })
  create(@Body() dto: CreatePromoCodeDto) {
    return this.promoCodesService.create(dto);
  }

  @Get()
  @ApiOperation({ summary: '[Admin] List promo codes' })
  @ApiOkResponse({ type: [PromoCode] })
  findAll() {
    return this.promoCodesService.findAll();
  }
}
