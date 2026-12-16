import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseFilePipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiInternalServerErrorResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { ApiAuth } from '../../common/decorators/api-auth.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { ErrorResponseDto } from '../../common/filters/error-response.dto';
import { PaginationQueryDto } from '../../common/pagination/pagination-query.dto';
import { PaginatedDto } from '../../common/pagination/paginated';
import { CreatePizzaDto } from './dto/create-pizza.dto';
import { UpdatePizzaDto } from './dto/update-pizza.dto';
import { UploadImageDto } from './dto/upload-image.dto';
import { Pizza } from './entities/pizza.entity';
import { MAX_IMAGE_SIZE } from './image-validation';
import { PizzasService } from './pizzas.service';

@ApiTags('Pizzas')
@ApiAuth()
@ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'Missing or invalid token' })
@Controller('pizzas')
export class PizzasController {
  constructor(private readonly pizzasService: PizzasService) {}

  @Get()
  @ApiOperation({ summary: 'List pizzas (paginated)' })
  @ApiOkResponse({ type: PaginatedDto(Pizza) })
  findAll(@Query() query: PaginationQueryDto) {
    return this.pizzasService.findAll(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get pizza details: description, image and ingredients' })
  @ApiOkResponse({ type: Pizza })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.pizzasService.findOne(id);
  }

  @Post()
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: '[Admin] Create a pizza' })
  @ApiCreatedResponse({ type: Pizza })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  create(@Body() dto: CreatePizzaDto) {
    return this.pizzasService.create(dto);
  }

  @Patch(':id')
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: '[Admin] Edit pizza: name, description, price, ingredients' })
  @ApiOkResponse({ type: Pizza })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePizzaDto) {
    return this.pizzasService.update(id, dto);
  }

  @Post(':id/image')
  @Roles(Role.ADMIN)
  // Multer enforces the size limit while streaming (413), so a huge upload is never buffered.
  @UseInterceptors(
    FileInterceptor('image', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_IMAGE_SIZE, files: 1 },
    }),
  )
  @ApiOperation({ summary: '[Admin] Upload or replace the pizza image' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: UploadImageDto })
  @ApiCreatedResponse({ type: Pizza })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: 'Missing or invalid image' })
  @ApiPayloadTooLargeResponse({ type: ErrorResponseDto, description: 'Image larger than 5 MB' })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  uploadImage(
    @Param('id', ParseUUIDPipe) id: string,
    // A missing file is a 400 ("File is required"); the type is checked by magic bytes in the service.
    @UploadedFile(new ParseFilePipe({ fileIsRequired: true })) file: Express.Multer.File,
  ) {
    return this.pizzasService.uploadImage(id, file);
  }

  @Delete(':id')
  @Roles(Role.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: '[Admin] Delete a pizza',
    description:
      'Soft-deletes the pizza, removes it from carts and deletes its image file in one transaction. ' +
      'If the image cannot be deleted, all database changes are rolled back (500).',
  })
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  @ApiInternalServerErrorResponse({ type: ErrorResponseDto, description: 'Image deletion failed' })
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.pizzasService.remove(id);
  }
}
