/*
 * Bentuk dan validasi body untuk POST /tickets/scan: `code` wajib berupa teks
 * tidak kosong, maksimal 100 karakter (mencegah input berukuran besar).
 */
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class ScanDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  code: string;
}
