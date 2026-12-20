/*
 * Penangkap semua exception agar respons error selalu berbentuk seragam
 * (lewat Utils.response). Error tak terduga disamarkan menjadi pesan umum.
 */
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { Utils } from '../utils/Utils';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    /* Respons sudah (sebagian) terkirim, mis. saat streaming; jangan menulis lagi. */
    if (res.headersSent) return;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      let message: string = exception.message;
      if (typeof body === 'string') {
        message = body;
      } else if (body && typeof body === 'object' && 'message' in body) {
        const m = (body as { message: unknown }).message;
        /* Pesan validasi (class-validator) berupa array, digabung menjadi satu kalimat. */
        message = Array.isArray(m) ? m.join('; ') : String(m);
      }
      const errorCode = HttpStatus[status] ?? 'ERROR';
      return Utils.response(res, status, false, message, errorCode);
    }

    /*
     * Exception non-HTTP: detail lengkap hanya masuk log, klien hanya menerima pesan umum agar tidak membocorkan internal server.
     */
    this.logger.error(
      exception instanceof Error
        ? (exception.stack ?? exception.message)
        : String(exception),
    );
    return Utils.response(
      res,
      HttpStatus.INTERNAL_SERVER_ERROR,
      false,
      'Something went wrong...',
      'INTERNAL_SERVER_ERROR',
    );
  }
}
