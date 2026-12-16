---
name: nest-feature-module
description: Use when adding a new feature module, endpoint or entity to this NestJS pizza-delivery API - gives the project's layering rules, file layout and the checklist (DTO validation, Swagger, roles, pagination, migration, tests).
---

# Adding a feature module

Follow the existing modules (`src/modules/cart` is the reference implementation).

## File layout

```
src/modules/<feature>/
  entities/<name>.entity.ts      # TypeORM entity, snake_case columns, @ApiProperty on exposed fields
  dto/<action>-<name>.dto.ts     # class-validator + JSDoc (/** ... @example ... */)
  <feature>.service.ts           # business logic, transactions, Logger
  <feature>.service.spec.ts      # Vitest unit tests (repositories mocked with vi.fn())
  <feature>.controller.ts        # HTTP only
  <feature>.module.ts            # TypeOrmModule.forFeature([...]); export the service if others need it
```

## Checklist

1. **Test first.** Write `<feature>.service.spec.ts` and construct the service with mocked dependencies: `new XService(repo as never, ...)`. Run `npx vitest run src/modules/<feature>` and watch it fail.
2. **Entity.** Use `@Column({ name: 'snake_case' })`, put money in `numeric(10,2)` with `decimalTransformer`, and use `timestamptz` dates. Hide secrets with `@Exclude()` **plus** `@ApiHideProperty()`: the Swagger CLI plugin documents every property, and `@Exclude()` alone does not remove it from the schema. Put `@ApiHideProperty()` on relations the API never loads, too (e.g. `user` on a child entity).
3. **Migration.** Use the `typeorm-migration` skill. Never enable `synchronize`.
4. **Service.**
   - Throw Nest HTTP exceptions (`NotFoundException`, `BadRequestException`, `ConflictException`).
   - Wrap multi-step writes in `dataSource.transaction`.
   - Log business events with `this.logger.log(...)`.
   - Use other modules **only through their exported services**.
5. **Controller.**
   - Add `@ApiTags` and `@ApiAuth()` (Bearer + email/password login in Swagger; not `@ApiBearerAuth()` alone) on the class, and `@ApiOperation` on every route.
   - Add the success response type plus `@Api*Response({ type: ErrorResponseDto })` for the route-specific errors (401/403/404/409, a 400 for a business rule).
   - A generic 400 (invalid UUID, query or body) and 429 (rate limit) are added to every matching route by `addCommonErrorResponses` in `main.ts`; document them yourself only to give a more specific description.
   - Validate UUID params with `ParseUUIDPipe`.
   - Use `@CurrentUser('id')` for the caller. Add `@Roles(Role.ADMIN)` for admin routes; use `@Public()` only for anonymous routes.
6. **Lists** take `PaginationQueryDto` (or a subclass), return `paginate(items, total, page, limit)` and are documented with `PaginatedDto(Entity)`.
7. **Register** the module in `AppModule.imports`.
8. **Verify:** `npm test && npm run lint && npm run build`. Then smoke-test the endpoint through Swagger at `/docs` and check in `/docs-json` that the schemas list only fields the API really returns.
