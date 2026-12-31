/*
 * Endpoint /configs. Saat ini hanya GET /configs/getHomeIcon (tanpa login) yang
 * dipakai aplikasi scanner untuk menampilkan logo di layar Home.
 */
import { Body, Controller, Get, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../../filters/auth.guard';
import { ConfigsService } from './configs.service';

@Controller('configs')
export class ConfigsController {
  constructor(private readonly configsService: ConfigsService) {}

  @Get('getHomeIcon')
  getHomeIcon(@Res() res: Response): void {
    return this.configsService.getHomeIcon(res);
  }

  @Get('getInfo')
  getInfo(@Res() res: Response): void {
    return this.configsService.getInfo(res);
  }

  @Get('getTicm')
  @UseGuards(AuthGuard)
  getTicm(@Res() res: Response): void {
    return this.configsService.getTicm(res);
  }

  @Post('setTicm')
  @UseGuards(AuthGuard)
  setTicm(@Res() res: Response, @Body('settings') settings: unknown): void {
    return this.configsService.setTicm(res, settings);
  }
}
