import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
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
import { AnalyticsService } from './analytics.service';
import { HighValueCustomersResponseDto, TopPizzaResponseDto } from './dto/analytics-response.dto';
import { TopPizzaQueryDto } from './dto/top-pizza-query.dto';

@ApiTags('Analytics')
@ApiAuth()
@Roles(Role.ADMIN)
@ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'Missing or invalid token' })
@ApiForbiddenResponse({ type: ErrorResponseDto, description: 'Admins only' })
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get('top-pizza')
  @ApiOperation({
    summary: '[Admin] Most frequently ordered pizza in a month',
    description:
      'Counts pizzas (by quantity) in non-cancelled orders. The month is taken in UTC. ' +
      'On a tie the pizza with more orders wins, then the smaller pizza id.',
  })
  @ApiOkResponse({ type: TopPizzaResponseDto })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: 'Invalid month format' })
  topPizza(@Query() query: TopPizzaQueryDto) {
    return this.analyticsService.topPizza(query.month);
  }

  @Get('high-value-customers')
  @ApiOperation({
    summary:
      "[Admin] Users (≥3 orders) whose average order value ≥ the average of all users' averages",
    description:
      'The overall average is the mean of the per-user average order values of every user with ' +
      'at least one non-cancelled order. Cancelled orders are ignored; deleted accounts count ' +
      'toward the overall average but are not listed.',
  })
  @ApiOkResponse({ type: HighValueCustomersResponseDto })
  highValueCustomers() {
    return this.analyticsService.highValueCustomers();
  }
}
