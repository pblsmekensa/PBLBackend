import { Global, Module } from '@nestjs/common';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { AuthGuard } from '../../filters/auth.guard';

@Global()
@Module({
  controllers: [DevicesController],
  providers: [DevicesService, AuthGuard],
  exports: [DevicesService],
})
export class DevicesModule {}