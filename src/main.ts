/*
 * Titik masuk (entry point) backend NestJS: memuat .env, memasang middleware
 * keamanan/parser, lalu menjalankan server HTTP sekaligus WebSocket gateway.
 */
import dotenv from 'dotenv';
/*
 * Dipanggil paling awal supaya process.env sudah terisi saat modul lain dimuat,
 * karena beberapa file membaca env di level modul (mis. COOKIE_MAXAGE, ALLOWED_ORIGINS).
 */
dotenv.config({ path: '.env' });

import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import helmet from 'helmet';
import { NestExpressApplication } from '@nestjs/platform-express';
import { json, urlencoded } from 'express';
import cookieParser from 'cookie-parser';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  /* Menambahkan header keamanan HTTP standar. */
  app.use(helmet());
  app.enableCors({
    // izinkan semua origin untuk pass, backend dipakai tidak hanya untuk frontend tetapi juga spreadsheet tiket
    origin: '*',
    // izinkan 3 headers untuk pass
    allowedHeaders: [
      'Content-Type',
      'X-Scanner-Key',
      'X-App-Version',
      'X-Device-Id',
      'X-Sheet-Key',
    ],
    // hanya izinkan 2 method untuk pass
    methods: ['GET', 'POST'],
  });
  /* Mengisi req.cookies; dipakai untuk membaca cookie sesi login. */
  app.use(cookieParser());
  /* Batas ukuran body request agar tidak bisa dibanjiri payload besar. */
  app.use(json({ limit: '5mb' }));
  app.use(urlencoded({ limit: '5mb', extended: true }));
  /*
   * Agar hook onModuleDestroy (menutup koneksi LISTEN, timer, dll.) ikut jalan saat proses dihentikan.
   */
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3000);
  console.log('STARTED');
}
void bootstrap();
