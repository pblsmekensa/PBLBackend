/*
 * Endpoint /devices untuk admin: melihat daftar perangkat scanner, memblokir, dan membuka blokir.
 * Semuanya memerlukan login admin.
 */
import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard } from '../../filters/auth.guard';
import { DevicesService } from './devices.service';

@Controller('devices')
@UseGuards(AuthGuard)
export class DevicesController {
  constructor(private readonly devicesService: DevicesService) {}

  @Post('flushDevice')
  flushDevice(@Res() res: Response): void {
    return this.devicesService.flushDevice(res);
  }

  @Get('list')
  list(@Res() res: Response): void {
    return this.devicesService.listDevices(res);
  }

  @Post('approve')
  approve(@Res() res: Response, @Body('id') id: unknown): void {
    return this.devicesService.approveDevice(res, id);
  }

  @Post('revoke')
  revoke(@Res() res: Response, @Body('id') id: unknown): void {
    return this.devicesService.revokeDevice(res, id);
  }

  @Post('block')
  block(
    @Req() req: Request,
    @Res() res: Response,
    @Body('id') id: unknown,
    @Body('reason') reason?: unknown,
  ): void {
    return this.devicesService.blockDevice(req, res, id, reason);
  }

  @Post('unblock')
  unblock(@Res() res: Response, @Body('id') id: unknown): void {
    return this.devicesService.unblockDevice(res, id);
  }
}
