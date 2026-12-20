/*
 * Endpoint /configs. Saat ini hanya GET /configs/getHomeIcon (tanpa login) yang
 * dipakai aplikasi scanner untuk menampilkan logo di layar Home.
 */
import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ConfigsService } from './configs.service';

@Controller('configs')
export class ConfigsController {
  constructor(private readonly configsService: ConfigsService) {}

  @Get('getHomeIcon')
  getHomeIcon(@Res() res: Response): void {
    return this.configsService.getHomeIcon(res);
  }
}
