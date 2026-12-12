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

  private assertDevice(header: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      this.devices.assertAllowed(header, (err, blocked) => {
        if (err) return reject(new Error(err));
        if (blocked) return reject(blocked);
        return resolve();
      });
    });
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const key = req.headers['x-scanner-key'];
    const expected = process.env['SCANNER_KEY']!;

    if (typeof key !== 'string')
      throw new UnauthorizedException('Scanner key tidak valid');

    const a = Buffer.from(key);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Scanner key tidak valid');
    }

    await this.checkVersion(req.headers['x-app-version']);
    if (req.headers['x-app-version'] !== '-1') {
      await this.assertDevice(req.headers['x-device-id']);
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
        'Versi aplikasi sudah usang. Silakan update.',
        426,
      );
    }
  }
}
