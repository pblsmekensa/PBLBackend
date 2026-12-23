/*
 * Exception 403 khusus untuk perangkat yang diblokir admin. Dibuat sebagai kelas
 * tersendiri agar guard dapat membedakannya dari 403 biasa dan menghentikan
 * pemeriksaan (lihat AuthOrScannerKeyGuard).
 */
import { ForbiddenException } from '@nestjs/common';

export class DeviceBlockedException extends ForbiddenException {
  constructor(reason?: string | null) {
    super(
      reason?.startsWith('Menunggu persetujuan')
        ? reason
        : reason
        ? `Perangkat ini diblokir: ${reason}`
        : 'Perangkat ini diblokir oleh admin',
    );
  }
}
