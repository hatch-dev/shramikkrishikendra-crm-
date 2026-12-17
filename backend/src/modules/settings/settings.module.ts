import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller.js';
import { TaxonomyController } from './taxonomy.controller.js';

@Module({ controllers: [SettingsController, TaxonomyController] })
export class SettingsModule {}
