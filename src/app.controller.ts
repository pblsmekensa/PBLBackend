/*
 * Endpoint health-check GET /. Aplikasi scanner memakainya sebagai probe untuk
 * memastikan server benar-benar terjangkau (https://github.com/pblsmekensa/PBLScanner/blob/master/src/services/connectivity.ts).
 */
import { Controller, Get, Res } from '@nestjs/common';
import { AppService } from './app.service';
import type { Response } from 'express';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  ping(@Res() res: Response): void {
    return this.appService.ping(res);
  }
}
