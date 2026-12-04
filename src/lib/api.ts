let accessTokenMemory: string | null = null;

export function setAccessToken(token: string | null): void {
  accessTokenMemory = token;
}

export function getAccessToken(): string | null {
  return accessTokenMemory;
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'MessengerPro',
    ...(options.headers as Record<string, string> | undefined),
  };

  if (accessTokenMemory) {
    headers.Authorization = `Bearer ${accessTokenMemory}`;
  }

  let res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    const refreshed = await tryRefreshSession();
    if (refreshed) {
      headers.Authorization = `Bearer ${accessTokenMemory}`;
      res = await fetch(path, {
        ...options,
        headers,
        credentials: 'include',
      });
    }
  }

  const contentType = res.headers.get('content-type') || '';
  const raw = await res.text();
  let data: unknown;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    const looksLikeHtml = /^\s*(<!doctype html|<html)/i.test(raw) || contentType.includes('text/html');
    if (looksLikeHtml) {
      throw new Error(
        `API request ${path} returned an HTML page instead of JSON (HTTP ${res.status}). Ensure the Messenger Pro backend server is running on the host and reload the page.`
      );
    }
    throw new Error(`API request ${path} returned invalid JSON (HTTP ${res.status}, ${contentType || 'unknown content type'}).`);
  }
  if (!res.ok) {
    throw new Error((data as { error?: string })?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function tryRefreshSession(): Promise<{
  accessToken: string;
  sessionId: string;
  user: import('./types').UserProfile;
  settings: import('./types').UserSettings;
} | null> {
  try {
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'MessengerPro',
      },
      credentials: 'include',
      body: JSON.stringify({}),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.accessToken) {
      accessTokenMemory = data.accessToken;
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

export function createWebSocketClient(
  onEvent: (event: string, payload: Record<string, unknown>) => void,
  onStatusChange?: (connected: boolean) => void
): { send: (event: string, payload: Record<string, unknown>) => void; close: () => void } {
  let ws: WebSocket | null = null;
  let closedByUser = false;
  let reconnectTimer: number | null = null;

  const connect = () => {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    ws.onopen = () => {
      onStatusChange?.(true);
      if (accessTokenMemory) {
        ws?.send(JSON.stringify({ event: 'auth:hello', payload: { token: accessTokenMemory } }));
      }
    };
    ws.onmessage = (e) => {
      try {
        const parsed = JSON.parse(e.data) as { event: string; payload: Record<string, unknown> };
        onEvent(parsed.event, parsed.payload);
      } catch {
        // Ignore malformed frame
      }
    };
    ws.onclose = () => {
      onStatusChange?.(false);
      if (!closedByUser) {
        reconnectTimer = window.setTimeout(connect, 2500);
      }
    };
  };

  connect();

  return {
    send(event, payload) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ event, payload }));
      }
    },
    close() {
      closedByUser = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    },
  };
}
