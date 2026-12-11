import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { db } from './db.js';

interface AuthedSocket extends WebSocket {
  userId?: string;
  role?: string;
  isAlive?: boolean;
}

const userSockets = new Map<string, Set<AuthedSocket>>();
let wss: WebSocketServer | null = null;

function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    if (key) result[key] = val;
  }
  return result;
}

function authenticateUpgradeToken(token: string): { id: string; role: string } | null {
  if (!token) return null;
  try {
    const dbSession = db
      .prepare('SELECT user_id, expires_at FROM user_sessions WHERE token = ? AND is_valid = 1')
      .get(token) as { user_id: string; expires_at: number } | undefined;
    if (!dbSession || dbSession.expires_at <= Date.now()) {
      return null;
    }
    const user = db
      .prepare('SELECT id, role, status FROM users WHERE id = ?')
      .get(dbSession.user_id) as { id: string; role: string; status: string } | undefined;
    if (!user || user.status !== 'active') {
      return null;
    }
    return { id: user.id, role: user.role };
  } catch {
    return null;
  }
}

export function getUnreadCountForUser(userId: string): number {
  try {
    const row = db
      .prepare('SELECT COUNT(*) as cnt FROM notifications WHERE recipient_id = ? AND is_read = 0')
      .get(userId) as { cnt: number } | undefined;
    return Number(row?.cnt || 0);
  } catch {
    return 0;
  }
}

export function attachRealtimeServer(httpServer: http.Server) {
  if (wss) return;

  wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (reqUrl.pathname !== '/ws/notifications') {
        return;
      }

      const queryToken = reqUrl.searchParams.get('token') || '';
      const cookies = parseCookies(req.headers.cookie);
      const token = queryToken || cookies['smartlab_session'] || '';

      const authedUser = authenticateUpgradeToken(token);
      if (!authedUser) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss!.handleUpgrade(req, socket, head, (ws) => {
        const client = ws as AuthedSocket;
        client.userId = authedUser.id;
        client.role = authedUser.role;
        client.isAlive = true;

        let bucket = userSockets.get(authedUser.id);
        if (!bucket) {
          bucket = new Set();
          userSockets.set(authedUser.id, bucket);
        }
        bucket.add(client);

        client.on('pong', () => {
          client.isAlive = true;
        });

        client.on('close', () => {
          const set = userSockets.get(authedUser.id);
          if (set) {
            set.delete(client);
            if (set.size === 0) {
              userSockets.delete(authedUser.id);
            }
          }
        });

        client.on('error', () => {
          // Handled cleanly on close
        });

        const unreadCount = getUnreadCountForUser(authedUser.id);
        client.send(
          JSON.stringify({
            type: 'connected',
            userId: authedUser.id,
            unreadCount,
          })
        );
      });
    } catch {
      socket.destroy();
    }
  });

  const heartbeatInterval = setInterval(() => {
    if (!wss) return;
    for (const ws of wss.clients) {
      const client = ws as AuthedSocket;
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch {
        // Ignore terminated socket ping
      }
    }
  }, 30_000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });
}

export function pushNotificationToUser(
  recipientId: string,
  payload: {
    type: 'notification:new' | 'request:updated' | 'notifications:read';
    notification?: any;
    request?: any;
    unreadCount?: number;
  }
) {
  const bucket = userSockets.get(recipientId);
  if (!bucket || bucket.size === 0) return;

  const message = JSON.stringify({
    ...payload,
    unreadCount: payload.unreadCount ?? getUnreadCountForUser(recipientId),
  });

  for (const client of bucket) {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(message);
      } catch {
        // Ignore broken pipe
      }
    }
  }
}

export function pushRealtimeEvent(
  recipientIds: string[],
  payload: Record<string, any>
) {
  if (!recipientIds || recipientIds.length === 0) return;
  const serialized = JSON.stringify(payload);
  for (const recipientId of new Set(recipientIds)) {
    const bucket = userSockets.get(recipientId);
    if (!bucket || bucket.size === 0) continue;
    for (const client of bucket) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(serialized);
        } catch {
          // Ignore broken pipe
        }
      }
    }
  }
}
