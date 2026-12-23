/*
 * Gateway socket.io untuk namespace /stats. Menerima koneksi aplikasi scanner
 * (dengan scanner key) dan dashboard admin (dengan token websocket), lalu
 * mengirim keadaan awal: status scanner, versi aplikasi, statistik tiket, dan sinyal refresh log.
 */
import {
  Logger,
  UnauthorizedException,
  Inject,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { Subscription } from 'rxjs';
import {
  approvalRequired,
  DevicesService,
} from '../routes/devices/devices.service';
import {
  OnGatewayConnection,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { timingSafeEqual } from 'crypto';
import type { Server, Socket } from 'socket.io';
import { RealtimeService } from './realtime.service';
import { DB } from '../database/database.provider';
import type { Database } from '../database/database.provider';
import { session } from '../database/drizzle/schema';
import { and, eq, gt } from 'drizzle-orm';

@WebSocketGateway({
  namespace: 'stats',
  cors: {
    /* Daftar origin yang diizinkan dibaca dari ALLOWED_ORIGINS (dipisah koma). */
    origin: (process.env.ALLOWED_ORIGINS ?? '').split(',').filter(Boolean),
  },
})
@Injectable()
export class RealtimeGateway
  implements OnGatewayInit, OnGatewayConnection, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(RealtimeGateway.name);
  private sub?: Subscription;

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly realtime: RealtimeService,
    @Inject(DB) private readonly db: Database,
    private readonly devices: DevicesService,
  ) {}

  /*
   * Saat sebuah perangkat diblokir, socket miliknya (dicari lewat fingerprint) langsung diberi tahu lalu diputus.
   */
  onModuleInit(): void {
    this.sub = this.devices.events$.subscribe((e) => {
      if (e.type !== 'blocked') return;
      void this.server.fetchSockets().then((sockets) => {
        for (const s of sockets) {
          if (s.data?.fp !== e.id) continue;
          /* Alasan ikut dikirim agar aplikasi bisa membedakan "diblokir" dan "menunggu". */
          this.devices.getBlock(e.id, (_, state) => {
            s.emit('blocked', { reason: state?.reason ?? null });
            setTimeout(() => s.disconnect(true), 100);
          });
        }
      });
    });
  }

  onModuleDestroy(): void {
    this.sub?.unsubscribe();
  }

  /* Server socket diserahkan ke RealtimeService agar service itu bisa menyiarkan event. */
  afterInit(server: Server): void {
    this.realtime.bind(server);
  }

  private getBlockState(
    fp: string,
    client: Socket,
  ): Promise<{ blocked: boolean; reason: string | null }> {
    return new Promise((resolve, reject) => {
      this.devices.getBlock(fp, (err, state) => {
        if (err || !state) return reject(new Error(err ?? 'getBlock failed'));
        return resolve(state);
      }, {
        appVersion: client.handshake.auth?.['appVersion'],
        ip:
          client.handshake.headers['x-forwarded-for'] ||
          client.handshake.address,
      });
    });
  }

  /*
   * Urutan: autentikasi -> cek blokir perangkat (jika ada hwId) -> kirim keadaan awal.
   * Koneksi yang gagal otentikasi langsung diputus.
   */
  async handleConnection(client: Socket): Promise<void> {
    console.log(
      '[ws] connection',
      client.id,
      Object.keys(client.handshake.auth ?? {}),
    );
    try {
      await this.authenticate(client);
      const fp = this.devices.fingerprint(client.handshake.auth?.['hwId']);
      if (!fp && client.handshake.auth?.['scannerKey'] && approvalRequired()) {
        throw new Error('hwId');
      }
      if (fp) {
        const { blocked, reason } = await this.getBlockState(fp, client);
        if (blocked) {
          client.emit('blocked', { reason });
          setTimeout(() => client.disconnect(true), 100);
          return;
        }
        /* Fingerprint disimpan di socket agar nanti bisa dicocokkan saat perangkat diblokir. */
        client.data = { ...client.data, fp };
      }
      const [active, version, stats] = await Promise.all([
        this.realtime.getScannerStatus(),
        this.realtime.getAppVersion(),
        this.realtime.getTicketStats(),
      ]);
      client.emit('scanner:status', { active });
      client.emit('app:version', version);
      client.emit('ticket:stats', stats);
      client.emit('ticket:refreshLogs', true);
      this.logger.log(`WS connected: ${client.id}`);
    } catch (e) {
      this.logger.error(
        `WS ditolak ${client.id}: ${e instanceof Error ? e.message : e}`,
      );
      client.disconnect(true);
    }
  }

  /*
   * Dua jalur masuk: scannerKey (aplikasi scanner) atau wsToken (dashboard admin yang sudah login).
   */
  private async authenticate(client: Socket): Promise<void> {
    const auth = client.handshake.auth ?? {};

    if (auth['scannerKey']) {
      this.assertKey(auth['scannerKey']);
      return;
    }

    if (auth['wsToken']) {
      await this.verifyWsToken(auth['wsToken']);
      return;
    }

    this.reject();
  }

  private async verifyWsToken(wsToken: string): Promise<void> {
    const rows = await this.db
      .select({
        id: session.id,
      })
      .from(session)
      .where(
        and(
          eq(session.id, wsToken!),
          gt(session.expiredAt, new Date().toISOString()),
          eq(session.key, String(process.env['COOKIE_WS'])),
        ),
      )
      .limit(1);

    if (!rows.length) this.reject();
  }

  private reject() {
    throw new UnauthorizedException({
      status: false,
      message: 'Unauthorized',
      code: 'UNAUTHORIZED',
    });
  }

  /* Perbandingan key dalam waktu konstan (lihat ScannerKeyGuard). */
  private assertKey(key: any): void {
    const expected = process.env['SCANNER_KEY'] ?? '';
    if (typeof key !== 'string') this.reject();
    const a = Buffer.from(key);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      this.reject();
    }
  }
}
