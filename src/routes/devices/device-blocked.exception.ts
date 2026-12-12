import { ForbiddenException } from '@nestjs/common';

export class DeviceBlockedException extends ForbiddenException {
  constructor(reason?: string | null) {
    super(
      reason
        ? `Perangkat ini diblokir: ${reason}`
        : 'Perangkat ini diblokir oleh admin',
    );
  }
}