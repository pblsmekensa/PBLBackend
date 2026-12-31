/*
 * Endpoint /auth: cek status login, login, logout, dan meminta akses websocket untuk dashboard.
 */
import {
  Controller,
  Res,
  Body,
  Post,
  Req,
  Get,
  UseGuards,
  Query,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import type { Response, Request } from 'express';
import { AuthGuard } from '../../filters/auth.guard';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Get('isLoggedIn')
  isLoggedIn(@Req() req: Request, @Res() res: Response): void {
    return this.authService.isLoggedIn(req, res);
  }

  @Get('checkUser')
  checkUser(@Res() res: Response, @Query('username') username: string): void {
    return this.authService.checkUser(res, username);
  }

  @Post('signIn')
  signIn(
    @Res() res: Response,
    @Body('username') username: string,
    @Body('pwd') pwd: string,
    @Body('origin') origin: string | null,
  ): void {
    return this.authService.signIn(res, username, pwd, origin);
  }

  @Post('signOut')
  signOut(@Req() req: Request, @Res() res: Response): void {
    return this.authService.signOut(res, req);
  }

  /*
   * Meminta token websocket (cookie COOKIE_WS) yang dipakai dashboard admin untuk terhubung ke socket.
   */
  @Post('requestConnect')
  @UseGuards(AuthGuard)
  requestConnect(@Req() req: Request, @Res() res: Response): void {
    return this.authService.requestConnect(res, req);
  }
}
