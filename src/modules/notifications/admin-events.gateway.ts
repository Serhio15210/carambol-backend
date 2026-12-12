import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { JwtStrategy } from '@/modules/auth/jwt.strategy';
import { RequestUser } from '@/modules/auth/types/request-user.type';
import { ClubStaffService } from '@/modules/clubs/club-staff.service';
import { UserRole } from '@/modules/users/types/user-role.enum';
import { JwtPayload } from '@/modules/auth/types/jwt-payload.type';

// Rooms: admins see every club, the staff of a club see only that club.
export const ADMINS_ROOM = 'admins';
export const clubRoom = (clubId: string) => `club:${clubId}`;

// What a socket carries after a successful handshake (socket.data is Socket.IO's per-socket storage).
export type AdminSocketData = { user?: RequestUser };

// The "controller" for sockets: the admin panel and the club staff connect here once and the server
// pushes booking events to them. Same port as the HTTP API (3000), path /socket.io/, namespace /admin.
@WebSocketGateway({ namespace: '/admin' })
export class AdminEventsGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(AdminEventsGateway.name);

  // With a namespace, Nest injects the namespace (not the whole server): emit() reaches only /admin.
  @WebSocketServer()
  server: Namespace;

  constructor(
    private readonly jwt: JwtService,
    private readonly jwtStrategy: JwtStrategy,
    private readonly clubStaff: ClubStaffService,
  ) {}

  // Lets in only a valid, not blocked user; everybody else is disconnected.
  // Guards (@Auth) do NOT run on a connection (checked in lesson 24), so this method is the only door.
  //   1) the token: socket.handshake.auth.token (type unknown). Not a string -> socket.disconnect(), return.
  //   2) the same checks as HTTP, in a try/catch (both THROW on a bad token):
  //        const payload = await this.jwt.verifyAsync<JwtPayload>(token);   // signature + expiry
  //        (import { JwtPayload } from '@/modules/auth/types/jwt-payload.type')
  //        const user = await this.jwtStrategy.validate(payload);          // revoked token, deleted user
  //      anything thrown -> socket.disconnect(), return. (There is no 401 here: this is not HTTP.)
  //   3) user.isBlocked -> socket.disconnect(), return.
  //   4) remember who it is: (socket.data as AdminSocketData).user = user
  // shortcut: the token is checked once, at connection; a socket outlives its token's expiry and a later
  // logout. Re-check on a timer or disconnect on logout when that matters.
  async handleConnection(socket: Socket): Promise<void> {
    if (socket.handshake.auth.token && typeof socket.handshake.auth.token === 'string') {
      try {
        const payload = await this.jwt.verifyAsync<JwtPayload>(socket.handshake.auth.token);
        const user = await this.jwtStrategy.validate(payload);
        if (user.isBlocked) {
          socket.disconnect();
          return;
        }
        (socket.data as AdminSocketData).user = user;
        await this.joinRooms(socket, user);
        this.logger.log(`Socket ${socket.id} connected as user ${user.id}`);
      } catch {
        socket.disconnect();
      }
    } else {
      socket.disconnect();
      return;
    }
  }

  // Puts the socket into the rooms of the events it may see.
  //   admin or superadmin (user.role)          -> socket.join(ADMINS_ROOM)
  //   anybody else: this.clubStaff.clubIdsOf(user.id)
  //     no clubs (a plain player)               -> socket.disconnect(): nothing for them in /admin
  //     otherwise                               -> socket.join(clubIds.map(clubRoom))   (one room per club)
  // Only the server can put a socket into a room: what the client asks for does not matter here.
  // shortcut: rooms are computed once, at connection; a manager removed from a club keeps its events
  // until reconnecting.
  async joinRooms(socket: Socket, user: RequestUser): Promise<void> {
    if ([UserRole.ADMIN, UserRole.SUPERADMIN].includes(user.role)) {
      await socket.join(ADMINS_ROOM);
    } else {
      const clubIds = await this.clubStaff.clubIdsOf(user.id);
      if (clubIds.length === 0) {
        socket.disconnect();
        return;
      }
      await socket.join(clubIds.map(clubRoom));
    }
  }

  // Lesson 24, step 5 calls this for every booking event: the admins and the staff of that club get it.
  // to(a).to(b) is a UNION of rooms, and a socket in both rooms gets the event once.
  notifyClub(clubId: string, event: string, payload: unknown): void {
    this.server.to(ADMINS_ROOM).to(clubRoom(clubId)).emit(event, payload);
  }

  handleDisconnect(socket: Socket): void {
    this.logger.log(`Socket ${socket.id} disconnected`);
  }

  // Request/response over the socket: the return value goes back to the client's acknowledgement callback.
  @SubscribeMessage('ping')
  ping(): string {
    return 'pong';
  }
}
