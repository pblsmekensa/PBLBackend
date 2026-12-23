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
export class DevicesController {
  constructor(private readonly devicesService: DevicesService) {}

  @Get('list')
  @UseGuards(AuthGuard)
  list(@Res() res: Response): void {
    return this.devicesService.listDevices(res);
  }

  @Post('approve')
  @UseGuards(AuthGuard)
  approve(@Res() res: Response, @Body('id') id: unknown): void {
    return this.devicesService.approveDevice(res, id);
  }

  @Post('revoke')
  @UseGuards(AuthGuard)
  revoke(@Res() res: Response, @Body('id') id: unknown): void {
    return this.devicesService.revokeDevice(res, id);
  }

  @Post('block')
  @UseGuards(AuthGuard)
  block(
    @Req() req: Request,
    @Res() res: Response,
    @Body('id') id: unknown,
    @Body('reason') reason?: unknown,
  ): void {
    return this.devicesService.blockDevice(req, res, id, reason);
  }

  @Post('unblock')
  @UseGuards(AuthGuard)
  unblock(@Res() res: Response, @Body('id') id: unknown): void {
    return this.devicesService.unblockDevice(res, id);
  }
}
