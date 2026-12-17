import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ProductsService, productListQuery, type ProductListQuery } from './products.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodQuery, ZodPipe, isoDate } from '../../common/zod.js';

const periodQuery = z.object({ from: isoDate, to: isoDate });

@ApiTags('Products')
@ApiBearerAuth()
@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PRODUCTS_VIEW)
  @ApiZodQuery(productListQuery)
  @ApiOperation({ summary: 'Product catalogue mirrored from WooCommerce with units sold, customers and seasons.' })
  list(@Query(new ZodPipe(productListQuery)) q: ProductListQuery) {
    return this.products.list(q);
  }

  @Get('facets')
  @RequirePermissions(PERMISSIONS.PRODUCTS_VIEW)
  facets() {
    return this.products.facets();
  }

  @Get('categories')
  @RequirePermissions(PERMISSIONS.PRODUCTS_VIEW)
  categories() {
    return this.products.categories();
  }

  @Get(':id/variations')
  @RequirePermissions(PERMISSIONS.PRODUCTS_VIEW)
  @ApiOperation({ summary: 'Variation drill-down: units sold and customers per variation.' })
  variations(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(periodQuery)) q: z.infer<typeof periodQuery>) {
    return this.products.variations(id, q.from, q.to);
  }
}
