/*
 * Guard gabungan: request lolos jika membawa scanner key yang valid ATAU sesi login admin.
 * Dipakai untuk endpoint yang dipanggil oleh aplikasi scanner maupun dashboard admin.
 */
import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { AuthGuard } from './auth.guard';
import { ScannerKeyGuard } from '../routes/tickets/tickets.guard';
import { DeviceBlockedException } from '../routes/devices/device-blocked.exception';

@Injectable()
export class AuthOrScannerKeyGuard implements CanActivate {
  private guards?: CanActivate[];

  constructor(private readonly moduleRef: ModuleRef) {}

  private async getGuards(): Promise<CanActivate[]> {
    /*
     * Guard dibuat sekali secara lazy lewat ModuleRef (dependency-nya ikut di-inject), lalu disimpan.
     * Urutan: scanner key dulu, baru sesi admin.
     */
    this.guards ??= [
      await this.moduleRef.create(ScannerKeyGuard),
      await this.moduleRef.create(AuthGuard),
    ];
    return this.guards;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    for (const guard of await this.getGuards()) {
      try {
        if (await guard.canActivate(ctx)) return true;
      } catch (e) {
        /* Perangkat yang diblokir langsung ditolak; tidak boleh lolos lewat jalur guard lain. */
        if (e instanceof DeviceBlockedException) throw e;
        /* Gagal otentikasi biasa (401/403): coba guard berikutnya. */
        if (e instanceof HttpException && [401, 403].includes(e.getStatus())) {
          continue;
        }
        throw e;
      }
    }
    throw new UnauthorizedException();
  }
}
