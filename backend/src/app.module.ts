import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { CoreModule } from './common/core.module.js';
import { FEATURE_MODULES } from './feature-modules.js';
import { AllExceptionsFilter } from './common/http-exception.filter.js';
import { SerializeInterceptor } from './common/serialize.interceptor.js';

@Module({
  imports: [CoreModule, ...FEATURE_MODULES],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: SerializeInterceptor },
  ],
})
export class AppModule {}
