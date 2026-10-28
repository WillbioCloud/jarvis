import { app, shell, ipcMain } from 'electron';
import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const REDIRECT_PORT = 8888;
const REDIRECT_URI = `http://127.0.0.1:${REDIRECT_PORT}/callback`;
const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-library-read',
].join(' ');

interface SpotifyTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
}

function getTokenPath(): string {
  return path.join(app.getPath('userData'), 'jarvis_spotify_tokens.json');
}

function loadTokens(): SpotifyTokens | null {
  try {
    const p = getTokenPath();
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch { return null; }
}

function saveTokens(t: SpotifyTokens) {
  try { fs.writeFileSync(getTokenPath(), JSON.stringify(t), 'utf-8'); } catch {}
}

function generatePkce() {
  const verifier = crypto.randomBytes(64).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function exchangeCode(code: string, verifier: string): Promise<SpotifyTokens | null> {
  const clientId = process.env.SPOTIFY_CLIENT_ID || '';
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) return null;

  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    client_id: clientId,
    code_verifier: verifier,
  });
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
    },
    body: params.toString(),
  });
  if (!res.ok) {
    console.warn('[Spotify] Falha no token exchange:', res.status, await res.text());
    return null;
  }
  const data: any = await res.json();
  const tokens: SpotifyTokens = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + (data.expires_in * 1000) - 60000,
  };
  saveTokens(tokens);
  return tokens;
}

async function refreshAccessToken(tokens: SpotifyTokens): Promise<SpotifyTokens | null> {
  const clientId = process.env.SPOTIFY_CLIENT_ID || '';
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) return null;

  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
    client_id: clientId,
  });
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
    },
    body: params.toString(),
  });
  if (!res.ok) {
    console.warn('[Spotify] Falha no refresh:', res.status);
    return null;
  }
  const data: any = await res.json();
  const updated: SpotifyTokens = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || tokens.refresh_token,
    expires_at: Date.now() + (data.expires_in * 1000) - 60000,
  };
  saveTokens(updated);
  return updated;
}

async function getValidToken(): Promise<string | null> {
  let tokens = loadTokens();
  if (!tokens) return null;
  if (Date.now() >= tokens.expires_at) {
    tokens = await refreshAccessToken(tokens);
    if (!tokens) return null;
  }
  return tokens.access_token;
}

async function spotifyApi(path: string, opts: RequestInit = {}): Promise<Response | null> {
  const token = await getValidToken();
  if (!token) return null;
  return fetch(`https://api.spotify.com/v1${path}`, {
    ...opts,
    headers: {
      ...(opts.headers || {}),
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });
}

async function pickActiveDeviceId(retries = 5, delayMs = 1500): Promise<string | null> {
  for (let i = 0; i < retries; i++) {
    const res = await spotifyApi('/me/player/devices');
    if (res && res.ok) {
      const data: any = await res.json();
      const devices = (data.devices || []) as any[];
      if (devices.length > 0) {
        const active = devices.find(d => d.is_active);
        if (active) return active.id;
        const desktop = devices.find(d => /computer|desktop|windows|mac/i.test(d.type || ''));
        return (desktop || devices[0]).id;
      }
    }
    if (i < retries - 1) {
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
  return null;
}

async function transferPlayback(deviceId: string) {
  await spotifyApi('/me/player', {
    method: 'PUT',
    body: JSON.stringify({ device_ids: [deviceId], play: true }),
  });
}

export async function spotifyStatus(): Promise<{ authenticated: boolean; clientIdConfigured: boolean; tokenExists: boolean }> {
  const clientIdConfigured = !!process.env.SPOTIFY_CLIENT_ID && !!process.env.SPOTIFY_CLIENT_SECRET;
  const tokens = loadTokens();
  return { authenticated: !!tokens && !!await getValidToken(), clientIdConfigured, tokenExists: !!tokens };
}

export async function spotifyStartAuth(): Promise<{ success: boolean; error?: string }> {
  const clientId = process.env.SPOTIFY_CLIENT_ID || '';
  if (!clientId) return { success: false, error: 'SPOTIFY_CLIENT_ID não configurado no .env' };

  const { verifier, challenge } = generatePkce();
  const authUrl = new URL('https://accounts.spotify.com/authorize');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
  authUrl.searchParams.set('scope', SCOPES);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('code_challenge', challenge);

  return new Promise((resolve) => {
    let resolved = false;
    const safe = (r: { success: boolean; error?: string }) => {
      if (!resolved) { resolved = true; try { server.close(); } catch {} ; resolve(r); }
    };

    const server = http.createServer(async (req, res) => {
      if (!req.url?.startsWith('/callback')) return;
      const url = new URL(req.url, `http://127.0.0.1:${REDIRECT_PORT}`);
      const code = url.searchParams.get('code');
      const error = url.searchParams.get('error');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (error || !code) {
        res.end(`<h1>Falha na autorização</h1><p>${error || 'Sem código'}</p>`);
        safe({ success: false, error: error || 'sem code' });
        return;
      }
      res.end(`<h1>Spotify conectado ao Jarvis!</h1><p>Pode fechar esta aba.</p>`);
      const tokens = await exchangeCode(code, verifier);
      safe(tokens ? { success: true } : { success: false, error: 'token exchange falhou' });
    });

    server.listen(REDIRECT_PORT, '127.0.0.1', () => {
      shell.openExternal(authUrl.toString()).catch(() => {});
      setTimeout(() => safe({ success: false, error: 'timeout de 2 minutos' }), 120000);
    });
  });
}

export async function spotifySearchTrack(query: string): Promise<any[] | { error: string }> {
  const res = await spotifyApi(`/search?q=${encodeURIComponent(query)}&type=track&limit=5`);
  if (!res) return { error: 'não autenticado. Peça ao usuário para rodar spotify_start_auth.' };
  if (!res.ok) return { error: `Spotify HTTP ${res.status}` };
  const data: any = await res.json();
  return (data.tracks?.items || []).map((t: any) => ({
    id: t.id,
    uri: t.uri,
    name: t.name,
    artist: t.artists?.[0]?.name,
    album: t.album?.name,
    duration_ms: t.duration_ms,
  }));
}

export async function spotifyListPlaylists(): Promise<any[] | { error: string }> {
  const res = await spotifyApi('/me/playlists?limit=50');
  if (!res) return { error: 'Não autenticado. Diga "autorize o Spotify" primeiro.' };
  if (!res.ok) return { error: `HTTP ${res.status}` };
  const data: any = await res.json();
  return (data.items || []).map((p: any) => ({
    id: p.id,
    name: p.name,
    tracks_total: p.tracks?.total || 0,
    uri: p.uri,
  }));
}

export async function spotifyPlayTrack(query: string): Promise<{ success: boolean; message: string }> {
  const search = await spotifySearchTrack(query);
  if ('error' in (search as any)) return { success: false, message: (search as any).error };
  const tracks = search as any[];
  if (tracks.length === 0) return { success: false, message: `Nenhuma faixa encontrada para "${query}"` };

  const deviceId = await pickActiveDeviceId();
  if (!deviceId) return { success: false, message: 'Spotify não encontrou um dispositivo ativo. Verifique se o app desktop está aberto e logado.' };
  await transferPlayback(deviceId);

  const res = await spotifyApi('/me/player/play', {
    method: 'PUT',
    body: JSON.stringify({ uris: [tracks[0].uri], device_id: deviceId }),
  });
  if (!res || !res.ok) return { success: false, message: `Falha ao tocar (HTTP ${res?.status})` };

  return { success: true, message: `Tocando "${tracks[0].name}" — ${tracks[0].artist}` };
}

export async function spotifyPlayPlaylist(nameOrId: string, trackPosition?: number): Promise<{ success: boolean; message: string }> {
  const playlists = await spotifyListPlaylists();
  if ('error' in (playlists as any)) return { success: false, message: (playlists as any).error };
  const list = playlists as any[];
  const target = list.find(p =>
    p.id === nameOrId || p.name.toLowerCase().includes(nameOrId.toLowerCase())
  );
  if (!target) {
    return { success: false, message: `Playlist "${nameOrId}" não encontrada. Suas playlists: ${list.slice(0, 5).map(p => p.name).join(', ')}` };
  }

  const deviceId = await pickActiveDeviceId();
  if (!deviceId) return { success: false, message: 'Spotify não encontrou um dispositivo ativo. Verifique se o app desktop está aberto e logado.' };
  await transferPlayback(deviceId);

  const body: any = { context_uri: target.uri, device_id: deviceId };
  if (typeof trackPosition === 'number' && trackPosition >= 0) {
    body.offset = { position: trackPosition };
  }

  const res = await spotifyApi('/me/player/play', {
    method: 'PUT',
    body: JSON.stringify(body),
  });
  if (!res || !res.ok) return { success: false, message: `Falha ao tocar playlist (HTTP ${res?.status})` };
  return { success: true, message: `Tocando playlist "${target.name}"${typeof trackPosition === 'number' ? ` na faixa ${trackPosition + 1}` : ''}.` };
}

export async function spotifyControl(action: 'pause' | 'resume' | 'next' | 'previous'): Promise<{ success: boolean; message: string }> {
  const map: Record<string, { method: string; path: string }> = {
    pause: { method: 'PUT', path: '/me/player/pause' },
    resume: { method: 'PUT', path: '/me/player/play' },
    next: { method: 'POST', path: '/me/player/next' },
    previous: { method: 'POST', path: '/me/player/previous' },
  };
  const { method, path } = map[action];
  const res = await spotifyApi(path, { method });
  if (!res || !res.ok) return { success: false, message: `Falha em ${action} (HTTP ${res?.status})` };
  return { success: true, message: `Comando "${action}" enviado ao Spotify.` };
}

export function registerSpotifyIPC(ipc: Electron.IpcMain) {
  ipc.handle('spotify:status', () => spotifyStatus());
  ipc.handle('spotify:auth-start', () => spotifyStartAuth());
  ipc.handle('spotify:search', (_e, q: string) => spotifySearchTrack(q));
  ipc.handle('spotify:play-track', (_e, q: string) => spotifyPlayTrack(q));
  ipc.handle('spotify:list-playlists', () => spotifyListPlaylists());
  ipc.handle('spotify:play-playlist', (_e, nameOrId: string, pos?: number) => spotifyPlayPlaylist(nameOrId, pos));
  ipc.handle('spotify:control', (_e, a: 'pause'|'resume'|'next'|'previous') => spotifyControl(a));
}
