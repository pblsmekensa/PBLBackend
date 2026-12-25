/*
 * Endpoint /admin untuk dashboard: finalisasi tiket, info status final, log scan,
 * daftar dan pencarian tiket, serta ganti password.
 */
import {
  Controller,
  Get,
  Query,
  Res,
  UseGuards,
  Post,
  Req,
  Body,
} from '@nestjs/common';
import type { Response, Request } from 'express';
import { AdminService } from './admins.service';
import { AuthGuard } from '../../filters/auth.guard';

@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Post('flushDevice')
  @UseGuards(AuthGuard)
  flushDevice(@Res() res: Response): void {
    return this.adminService.flushDevice(res);
  }

  @Post('makeFinal')
  @UseGuards(AuthGuard)
  makeFinal(@Res() res: Response): void {
    return this.adminService.makeFinal(res);
  }

  /*
   * Sengaja tanpa guard: hanya mengembalikan status final (isFinal) dan tidak berisi data sensitif.
   */
  @Get('getInfo')
  getInfo(@Res() res: Response): void {
    return this.adminService.getInfo(res);
  }

  @Get('getLogs')
  @UseGuards(AuthGuard)
  getLogs(
    @Res() res: Response,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ): void {
    return this.adminService.getLogs(res, page, limit);
  }

  @Get('getTickets')
  @UseGuards(AuthGuard)
  getTickets(
    @Res() res: Response,
    @Query('type') type?: string,
    @Query('year') year?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ): void {
    return this.adminService.getTickets(res, type, year, page, limit);
  }

  @Get('searchTickets')
  @UseGuards(AuthGuard)
  searchTickets(
    @Res() res: Response,
    @Query('q') q?: string,
    @Query('type') type?: string,
    @Query('year') year?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ): void {
    return this.adminService.searchTickets(res, q, type, year, page, limit);
  }

  /* Tanpa AuthGuard karena service sendiri memeriksa sesi dan izin `change_password`. */
  @Post('changePassword')
  changePassword(
    @Req() req: Request,
    @Res() res: Response,
    @Body('username') username: string,
    @Body('password') password: string,
  ): void {
    return this.adminService.changePassword(res, req, username, password);
  }
}
