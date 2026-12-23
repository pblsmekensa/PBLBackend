/*
 * ScannerKeyGuard: pintu masuk untuk request dari aplikasi scanner. Memeriksa
 * (1) scanner key, (2) versi aplikasi tidak lebih lama dari versi minimum, dan
 * (3) perangkat tidak sedang diblokir admin.
 */
import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import { AppVersionService } from './app-version.service';
import { DevicesService } from '../devices/devices.service';

function parseVersion(v: string): number[] {
  return v
    .split('+')[0]
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
}

/* Membandingkan versi per bagian secara numerik ("1.10.0" lebih baru dari "1.9.0"). */
function isOlder(current: string, minimum: string): boolean {
  const a = parseVersion(current);
  const b = parseVersion(minimum);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

@Injectable()
export class ScannerKeyGuard implements CanActivate {
  constructor(
    private readonly versions: AppVersionService,
    private readonly devices: DevicesService,
  ) {}

  /*
   * Membungkus callback DevicesService.assertAllowed menjadi Promise; menolak (reject) jika perangkat diblokir.
   */
  private assertDevice(
    headers: Record<string, unknown>,
    ip: unknown,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      this.devices.assertAllowed(headers['x-device-id'], (err, blocked) => {
        if (err) return reject(new Error(err));
        if (blocked) return reject(blocked);
        return resolve();
      }, { appVersion: headers['x-app-version'], ip: headers['x-forwarded-for'] || ip });
    });
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const scannerKey = req.headers['x-scanner-key'];
    const ssKey = req.headers['x-sheet-key'];

    // Pakai scanner key kalau ada, kalau tidak pakai SS key
    const useScanner = typeof scannerKey === 'string' && scannerKey.length > 0;
    const key = useScanner ? scannerKey : ssKey;
    const expected = process.env[useScanner ? 'SCANNER_KEY' : 'SHEET_KEY'];

    if (typeof key !== 'string' || !expected)
      throw new UnauthorizedException('Key tidak valid');

    const a = Buffer.from(key);
    const b = Buffer.from(expected);
    /* Panjang dicek dulu karena timingSafeEqual melempar error bila panjangnya berbeda. */
    if (a.length !== b.length || !timingSafeEqual(a, b))
      throw new UnauthorizedException('Key tidak valid');

    await this.checkVersion(req.headers['x-app-version']);
    /* Request dari spreadsheet dilewati utk cek blokir. */
    /* Ditentukan dari key yang dipakai, bukan dari header versi yang bisa diisi sembarang. */
    if (useScanner) {
      await this.assertDevice(req.headers, req.ip);
    }
    return true;
  }

  private async checkVersion(header: unknown): Promise<void> {
    const raw = typeof header === 'string' ? header.trim() : '';
    // versi khusus spreadsheet, karena API ini juga dipakai di sana
    if (raw === '-1') return;

    const latest = await this.versions.getLatestVersion();
    if (!latest) return;

    if (isOlder(raw, latest)) {
      throw new HttpException(
        /* Status 426 (Upgrade Required) dikenali aplikasi scanner untuk menampilkan layar update. */
        'Versi aplikasi sudah usang. Silakan update.',
        426,
      );
    }
  }
}
