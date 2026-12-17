import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { SeasonalService, associationInput, calendarInput, calendarUpdate, type AssociationInput, type CalendarInput, type CalendarUpdate } from './seasonal.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ZodPipe } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

const templateQuery = z.object({
  reactivationDays: z.coerce.number().int().min(1).max(3650).optional(),
  productA: z.string().uuid().optional(),
  productB: z.string().uuid().optional(),
});

@ApiTags('Seasonal')
@ApiBearerAuth()
@Controller('seasonal')
export class SeasonalController {
  constructor(private readonly seasonal: SeasonalService) {}

  @Get('calendar')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'State-wise crop calendar with approval status.' })
  calendar(@Query('state') state?: string) {
    return this.seasonal.listCalendar(state);
  }

  @Post('calendar')
  @RequirePermissions(PERMISSIONS.CALENDAR_EDIT)
  @ApiZodBody(calendarInput)
  create(@Body(new ZodPipe(calendarInput)) body: CalendarInput, @CurrentUser() actor: Actor) {
    return this.seasonal.createEntry(body, actor);
  }

  @Put('calendar/:id')
  @RequirePermissions(PERMISSIONS.CALENDAR_EDIT)
  @ApiZodBody(calendarUpdate)
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(calendarUpdate)) body: CalendarUpdate, @CurrentUser() actor: Actor) {
    return this.seasonal.updateEntry(id, body, actor);
  }

  @Delete('calendar/:id')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.CALENDAR_EDIT)
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    await this.seasonal.deleteEntry(id, actor);
  }

  @Post('calendar/:id/approve')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CALENDAR_APPROVE)
  @ApiOperation({ summary: 'Mark a calendar entry as approved by the client.' })
  approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    return this.seasonal.setApproval(id, true, actor);
  }

  @Post('calendar/:id/unapprove')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CALENDAR_APPROVE)
  unapprove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    return this.seasonal.setApproval(id, false, actor);
  }

  @Get('associations')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  associations() {
    return this.seasonal.listAssociations();
  }

  @Post('associations')
  @RequirePermissions(PERMISSIONS.CALENDAR_EDIT)
  @ApiZodBody(associationInput)
  createAssociation(@Body(new ZodPipe(associationInput)) body: AssociationInput, @CurrentUser() actor: Actor) {
    return this.seasonal.createAssociation(body, actor);
  }

  @Put('associations/:id')
  @RequirePermissions(PERMISSIONS.CALENDAR_EDIT)
  @ApiZodBody(associationInput)
  updateAssociation(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(associationInput)) body: AssociationInput, @CurrentUser() actor: Actor) {
    return this.seasonal.updateAssociation(id, body, actor);
  }

  @Delete('associations/:id')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.CALENDAR_EDIT)
  async deleteAssociation(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    await this.seasonal.deleteAssociation(id, actor);
  }

  @Get('templates')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'The 5 seasonal segment templates with pre-filled rules and live counts (or what is missing).' })
  templates(@Query(new ZodPipe(templateQuery)) q: z.infer<typeof templateQuery>) {
    return this.seasonal.templates(q);
  }
}
