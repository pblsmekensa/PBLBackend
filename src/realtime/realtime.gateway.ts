import {
  Logger,
  UnauthorizedException,
  Inject,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { Subscription } from 'rxjs';
import { DevicesService } from '../routes/devices/devices.service';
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

  onModuleInit(): void {
    this.sub = this.devices.events$.subscribe((e) => {
      if (e.type !== 'blocked') return;
      void this.server.fetchSockets().then((sockets) => {
        for (const s of sockets) {
          if (s.data?.fp !== e.id) continue;
          s.emit('blocked', {});
          setTimeout(() => s.disconnect(true), 100);
        }
      });
    });
  }

  onModuleDestroy(): void {
    this.sub?.unsubscribe();
  }

  afterInit(server: Server): void {
    this.realtime.bind(server);
  }

  private getBlockState(
    fp: string,
  ): Promise<{ blocked: boolean; reason: string | null }> {
    return new Promise((resolve, reject) => {
      this.devices.getBlock(fp, (err, state) => {
        if (err || !state) return reject(new Error(err ?? 'getBlock failed'));
        return resolve(state);
      });
    });
  }

  async handleConnection(client: Socket): Promise<void> {
    console.log(
      '[ws] connection',
      client.id,
      Object.keys(client.handshake.auth ?? {}),
    );
    try {
      await this.authenticate(client);
      const fp = this.devices.fingerprint(client.handshake.auth?.['hwId']);
      if (fp) {
        const { blocked, reason } = await this.getBlockState(fp);
        if (blocked) {
          client.emit('blocked', { reason });
          setTimeout(() => client.disconnect(true), 100);
          return;
        }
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
