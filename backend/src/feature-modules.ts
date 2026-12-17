import { AuthModule } from './modules/auth/auth.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { ExportsModule } from './modules/exports/exports.module.js';
import { CustomersModule } from './modules/customers/customers.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { WooCommerceModule } from './modules/woocommerce/woocommerce.module.js';
import { OrdersModule } from './modules/orders/orders.module.js';
import { ProductsModule } from './modules/products/products.module.js';
import { ImportsModule } from './modules/imports/imports.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { SearchModule } from './modules/search/search.module.js';
import { SegmentsModule } from './modules/segments/segments.module.js';
import { SeasonalModule } from './modules/seasonal/seasonal.module.js';
import { ListsModule } from './modules/lists/lists.module.js';
import { CampaignsModule } from './modules/campaigns/campaigns.module.js';
import { WhatsAppModule } from './modules/whatsapp/whatsapp.module.js';

/** Every CRM feature module. Shared by the API (app.module) and the worker (worker.module). */
export const FEATURE_MODULES = [
  HealthModule,
  AuthModule,
  UsersModule,
  SettingsModule,
  ExportsModule,
  CustomersModule,
  WooCommerceModule,
  OrdersModule,
  ProductsModule,
  ImportsModule,
  ReportsModule,
  DashboardModule,
  SearchModule,
  SegmentsModule,
  SeasonalModule,
  ListsModule,
  CampaignsModule,
  WhatsAppModule,
];
