import { AppNotification, LabAbsenceRequest } from '../types.ts';
import { getStoredToken } from './api.ts';

export type RealtimeNotificationEvent =
  | { type: 'connected'; userId: string; unreadCount: number }
  | {
      type: 'notification:new';
      notification: AppNotification;
      request?: LabAbsenceRequest;
      unreadCount: number;
    }
  | {
      type: 'request:updated';
      request: LabAbsenceRequest;
      unreadCount: number;
    }
  | {
      type: 'notifications:read';
      unreadCount: number;
    }
  | {
      type: 'quiz:status';
      quizId: string;
      isStarted: boolean;
      startedAt?: string | null;
    }
  | {
      type: 'lab:access_updated';
      assignmentId?: string;
      isLocked?: boolean;
      date?: string;
    }
  | {
      type: 'absence:work_assigned';
      itemType: 'lab' | 'quiz';
      itemId: string;
    };

type EventListener = (event: RealtimeNotificationEvent) => void;

class RealtimeNotificationsClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<EventListener>();
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private intentionallyClosed = false;

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    this.ensureConnected();

    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.disconnect();
      }
    };
  }

  private ensureConnected() {
    if (typeof window === 'undefined') return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const token = getStoredToken();
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = token ? `?token=${encodeURIComponent(token)}` : '';
    const url = `${protocol}//${window.location.host}/ws/notifications${qs}`;

    this.intentionallyClosed = false;

    try {
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.onopen = () => {
        this.reconnectAttempts = 0;
      };

      socket.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(msg.data) as RealtimeNotificationEvent;
          for (const listener of this.listeners) {
            listener(parsed);
          }
        } catch {
          // Ignore malformed frame
        }
      };

      socket.onclose = () => {
        if (this.ws === socket) {
          this.ws = null;
        }
        if (!this.intentionallyClosed && this.listeners.size > 0) {
          this.scheduleReconnect();
        }
      };

      socket.onerror = () => {
        // Error transitions cleanly into onclose
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer !== null) return;
    const delayMs = Math.min(15_000, 1_000 * Math.pow(1.5, this.reconnectAttempts));
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.listeners.size > 0 && !this.intentionallyClosed) {
        this.ensureConnected();
      }
    }, delayMs);
  }

  disconnect() {
    this.intentionallyClosed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
  }
}

export const realtimeNotifications = new RealtimeNotificationsClient();
