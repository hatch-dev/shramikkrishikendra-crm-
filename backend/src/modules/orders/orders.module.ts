import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module.js';
import { WooCommerceModule } from '../woocommerce/woocommerce.module.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';

/** Orders (M4, read-only mirror of WooCommerce). */
@Module({
  imports: [CustomersModule, WooCommerceModule],
  controllers: [OrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
