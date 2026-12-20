/*
 * Endpoint /app: info versi terbaru (GET /app/version) dan link unduh APK (GET /app/download).
 * Keduanya tanpa guard (publik), sehingga aplikasi dapat memeriksa versi dan mengunduh pembaruan.
 */
import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AppsService } from './apps.service';

@Controller('app')
export class AppsController {
  constructor(private readonly apps: AppsService) {}

  @Get('version')
  version(@Res() res: Response): void {
    return this.apps.version(res);
  }

  @Get('download')
  download(@Res() res: Response): void {
    return this.apps.download(res);
  }
}
