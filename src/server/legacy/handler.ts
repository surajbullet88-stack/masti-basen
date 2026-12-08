// Bridges an incoming web Request to the original MastiBase Express-style app.
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import app from "./app";
import { db } from "./db";
import { isCloudAuthToken, resolveUserFromAuth, verifyInternalAuthToken, verifySignedUploadToken } from "./middleware/auth";
import { createRes } from "./shims/express";
import {
  getSafeServeMimeType,
  isSupportedServeKey,
  MAX_UPLOAD_FILE_BYTES,
  normalizeUploadedMime,
  resolveContainedPath,
  validateUploadedFileBytes,
} from "./services/uploadSafety";
import { normalizeStorageKey, parseByteRange } from "./services/videoQuality";
import {
  schedulePendingVideosSweep,
  scheduleServerAutoQuality,
  type ServerStorageBridge,
} from "./services/serverAutoQuality";
import { verifyFirebaseIdToken } from "./services/firebaseVerify";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS, PATCH",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key, x-user-id, x-user-name, X-Requested-With, Range, Accept, Cache-Control",
  "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type",
};

const UPLOAD_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "sandbox",
};

const LOCAL_UPLOADS_DIR = "/tmp/mastibase-uploads";
const LOCAL_CHUNKS_DIR = "/tmp/mastibase-chunks";
const LOCAL_STATE_FILE = "/tmp/mastibase_state.json";
let localHydrated = false;
let writeTail: Promise<void> = Promise.resolve();

function runWithWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeTail.then(fn, fn);
  writeTail = next.then(() => undefined, () => undefined);
  return next;
}

function hasSupabaseAdminEnv(): boolean {
  if (process.env["VITEST"] === "true" || process.env["NODE_ENV"] === "test") return false;
  return Boolean(process.env["SUPABASE_URL"] && process.env["SUPABASE_SERVICE_ROLE_KEY"]);
}

function persistLocalStateFile() {
  if (process.env["VITEST"] === "true" || process.env["NODE_ENV"] === "test") return;
  try {
    const tmpFile = `${LOCAL_STATE_FILE}.tmp.${Date.now()}`;
    fs.writeFileSync(tmpFile, JSON.stringify(db.__snapshot()));
    fs.renameSync(tmpFile, LOCAL_STATE_FILE);
  } catch (err) {
    console.error("[MastiBase] Failed to persist local state:", err);
  }
}

function resolveMediaForStorageKey(safeKey: string): {
  found: boolean;
  isPrivate: boolean;
  ownerId?: string;
  mediaId: string;
  tokenVersion: number;
} {
  const encodedKey = safeKey.split("/").map(encodeURIComponent).join("/");
  const suffixPlain = `/uploads/${safeKey}`;
  const suffixEncoded = `/uploads/${encodedKey}`;

  const matchesUrl = (raw?: string) => {
    if (!raw || typeof raw !== "string") return false;
    const withoutQuery = (raw.split("?")[0] ?? "").split("#")[0] ?? "";
    return withoutQuery.endsWith(suffixPlain) || withoutQuery.endsWith(suffixEncoded);
  };

  for (const media of db.getAllMedia()) {
    let referencesKey =
      media.storedName === safeKey ||
      matchesUrl(media.fileUrl) ||
      matchesUrl(media.videoUrl) ||
      matchesUrl(media.posterUrl) ||
      matchesUrl(media.thumbnailUrl) ||
      matchesUrl(media.music?.url);

    if (!referencesKey && media.qualityFiles) {
      referencesKey = Object.values(media.qualityFiles).some((v) => v === safeKey);
    }

    if (!referencesKey && media.hlsFiles) {
      for (const entry of Object.values(media.hlsFiles)) {
        if (!entry) continue;
        if (
          entry.playlist === safeKey ||
          entry.initSegment === safeKey ||
          (Array.isArray(entry.segments) && entry.segments.includes(safeKey))
        ) {
          referencesKey = true;
          break;
        }
      }
    }

    if (referencesKey) {
      return {
        found: true,
        isPrivate: media.visibility === "private",
        ownerId: media.userId,
        mediaId: media.id,
        tokenVersion: Math.max(1, Math.floor(Number((media as any).tokenVersion) || 1)),
      };
    }
  }

  for (const user of db.getUsers()) {
    if (matchesUrl((user as any).avatarUrl)) {
      return {
        found: true,
        isPrivate: false,
        ownerId: user.id,
        mediaId: "",
        tokenVersion: 1,
      };
    }
  }

  return { found: false, isPrivate: true, mediaId: "", tokenVersion: 1 };
}

function canonicalApiPath(pathname: string): string {
  return pathname.replace(/^\/api\/v1(?=\/|$)/, "/api");
}

function isPublicLegacyRequest(method: string, pathname: string): boolean {
  const path = canonicalApiPath(pathname);
  if (method === "GET") {
    return [
      /^\/api\/?$/,
      /^\/api\/(?:health|status|discovery|admob)$/,
      /^\/api\/videos(?:\/(?:feed|for-you|admob|[^/]+))?$/,
      /^\/api\/videos\/social\/(?:videos\/[^/]+\/comments|live\/[^/]+)$/,
      /^\/api\/media(?:\/(?:search|stream\/[^/]+|[^/]+))?$/,
      /^\/api\/search$/,
      /^\/api\/hls\/[^/]+\/(?:master\.m3u8|[^/]+\/index\.m3u8|[^/]+\/segment\/[^/]+)$/,
      /^\/api\/social\/(?:like|likes|comment|comments|share)\/[^/]+$/,
      /^\/api\/social\/monetization\/(?:config|stats\/config)$/,
    ].some((route) => route.test(path));
  }

  if (method === "POST") {
    return [
      /^\/api\/auth\/(?:google|phone|email-sync|check-recovery|firebase-login|firebase-sync)$/,
      /^\/api\/social\/(?:watch|share|shares)$/,
      /^\/api\/videos\/(?:watch|social\/videos\/[^/]+\/(?:watch|share))$/,
    ].some((route) => route.test(path));
  }

  return false;
}

async function hasValidRequestCredential(
  request: Request,
  url: URL,
  supabaseAdmin: any,
  useSupabase: boolean
): Promise<boolean> {
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  const apiKeyCandidates = new Set<string>();
  const headerKey = request.headers.get("x-api-key")?.trim();
  if (headerKey) apiKeyCandidates.add(headerKey);
  const queryKey = url.searchParams.get("apiKey")?.trim();
  const snakeQueryKey = url.searchParams.get("api_key")?.trim();
  if (queryKey) apiKeyCandidates.add(queryKey);
  if (snakeQueryKey) apiKeyCandidates.add(snakeQueryKey);
  if (bearer.startsWith("mb_")) apiKeyCandidates.add(bearer);

  for (const candidate of apiKeyCandidates) {
    if (useSupabase && supabaseAdmin) {
      try {
        const { data, error } = await supabaseAdmin.rpc("verify_legacy_api_key", { candidate });
        if (!error && data === true) return true;
      } catch {
        // Do not hydrate the full account snapshot if the key check is unavailable.
      }
    } else if (db.findUserByApiKey(candidate)) {
      return true;
    }
  }

  if (bearer && isCloudAuthToken(bearer) && useSupabase && supabaseAdmin) {
    try {
      const { data, error } = await supabaseAdmin.auth.getUser(bearer);
      if (!error && data.user?.email && (data.user.email_confirmed_at || data.user.confirmed_at)) {
        return true;
      }
    } catch {
      // Do not accept an unverified or invalid hosted-auth token.
    }
  }

  if (!bearer || bearer.startsWith("mb_")) return false;
  if (verifyInternalAuthToken(bearer)) return true;
  try {
    await verifyFirebaseIdToken(bearer);
    return true;
  } catch {
    return false;
  }
}

export async function proxyStorageObject(
  request: Request,
  signedUrl: string,
  expectedStorageOrigin: string,
  contentType: string,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  const notFound = () => Response.json(
    { success: false, error: "Media file not found" },
    { status: 404, headers: { ...CORS, ...UPLOAD_SECURITY_HEADERS, "Cache-Control": "private, no-store" } }
  );

  try {
    const target = new URL(signedUrl);
    const expectedOrigin = new URL(expectedStorageOrigin).origin;
    if (target.protocol !== "https:" || target.origin !== expectedOrigin) {
      return Response.json(
        { success: false, error: "Media file not found" },
        { status: 404, headers: { ...CORS, ...UPLOAD_SECURITY_HEADERS, "Cache-Control": "private, no-store" } }
      );
    }

    const upstreamHeaders = new Headers();
    const range = request.headers.get("range");
    if (range && /^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
      upstreamHeaders.set("Range", range);
    }
    const upstream = await fetcher(target.href, {
      method: "GET",
      headers: upstreamHeaders,
      redirect: "follow",
    });
    if (upstream.status === 404) return notFound();
    if (upstream.status === 416) {
      return new Response(null, {
        status: 416,
        headers: {
          ...CORS,
          ...UPLOAD_SECURITY_HEADERS,
          "Accept-Ranges": "bytes",
          "Content-Range": upstream.headers.get("content-range") || "bytes */*",
          "Cache-Control": "private, no-store",
        },
      });
    }
    if (!upstream.ok && upstream.status !== 206) return notFound();

    const responseHeaders = new Headers({
      ...CORS,
      ...UPLOAD_SECURITY_HEADERS,
      "Content-Type": contentType,
      "Cache-Control": "private, no-store",
      "Accept-Ranges": upstream.headers.get("accept-ranges") || "bytes",
    });
    for (const name of ["content-length", "content-range", "etag", "last-modified"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return notFound();
  }
}

export async function handleLegacy(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const url = new URL(request.url);
  const apiPath = canonicalApiPath(url.pathname);
  if (request.method === "HEAD" && (apiPath === "/api" || apiPath.startsWith("/api/") || url.pathname.startsWith("/uploads/"))) {
    return Response.json(
      { success: false, error: "HEAD requests are not supported for this resource." },
      { status: 405, headers: { ...CORS, Allow: "GET, POST, PUT, PATCH, DELETE, OPTIONS", "Cache-Control": "no-store" } }
    );
  }
  if (request.method === "POST" && apiPath === "/api/auth/check-recovery") {
    return Response.json(
      {
        success: true,
        message: "If this email has saved app data, signing in with Firebase using it will reconnect that data.",
      },
      { headers: { ...CORS, "Cache-Control": "no-store" } }
    );
  }

  const useSupabase = hasSupabaseAdminEnv();

  let bucket: any = null;
  let supabaseAdmin: any = null;
  if (useSupabase) {
    const mod = await import("@/integrations/supabase/client.server");
    supabaseAdmin = mod.supabaseAdmin;
    bucket = supabaseAdmin.storage.from("uploads");
  }

  const isApiRequest = apiPath === "/api" || apiPath.startsWith("/api/");
  if (isApiRequest && !isPublicLegacyRequest(request.method, url.pathname)) {
    const hasValidCredential = await hasValidRequestCredential(request, url, supabaseAdmin, useSupabase);
    if (!hasValidCredential) {
      return Response.json(
        { success: false, error: "Authentication required." },
        { status: 401, headers: { ...CORS, "Cache-Control": "no-store" } }
      );
    }
  }

  const hydrateLocalStateOnce = () => {
    if (!localHydrated) {
      localHydrated = true;
      if (process.env["VITEST"] !== "true" && process.env["NODE_ENV"] !== "test" && fs.existsSync(LOCAL_STATE_FILE)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(LOCAL_STATE_FILE, "utf-8"));
          db.__hydrate(parsed);
        } catch {
          // Use default seeded db state
        }
      }
    }
    db.__dirty = false;
  };

  const loadDbState = async (): Promise<boolean> => {
    let allowSupabaseWrite = true;
    if (useSupabase && supabaseAdmin) {
      try {
        const { data: row, error: loadError } = await supabaseAdmin
          .from("app_state")
          .select("data")
          .eq("id", 1)
          .maybeSingle();

        if (loadError) {
          allowSupabaseWrite = false;
          console.warn("[MastiBase] Supabase app_state unavailable, falling back to local state:", loadError.message);
          hydrateLocalStateOnce();
        } else {
          db.__dirty = false;
          if (row?.data) {
            db.__hydrate(row.data);
          }
        }
      } catch (err: any) {
        allowSupabaseWrite = false;
        console.warn("[MastiBase] Supabase app_state request failed, falling back to local state:", err?.message || err);
        hydrateLocalStateOnce();
      }
    } else {
      hydrateLocalStateOnce();
    }
    return allowSupabaseWrite;
  };

  const loadAuthRoles = async (): Promise<void> => {
    if (!useSupabase || !supabaseAdmin) return;
    try {
      const { data: roleRows, error } = await supabaseAdmin
        .from("user_roles")
        .select("user_id, role");
      if (error) {
        console.error("[MastiBase] Failed to load account roles:", error.message);
        db.__applyAuthRoles({});
        return;
      }
      const roleByAuthUserId: Record<string, string> = {};
      for (const row of roleRows ?? []) {
        if (row.user_id && row.role) roleByAuthUserId[row.user_id] = row.role;
      }
      db.__applyAuthRoles(roleByAuthUserId);
    } catch (error) {
      console.error("[MastiBase] Failed to load account roles:", error);
      db.__applyAuthRoles({});
    }
  };

  // Media files: serve from Supabase storage if configured, otherwise local /tmp/mastibase-uploads with full HTTP 206 Byte-Range streaming.
  if (url.pathname.startsWith("/uploads/")) {
    let rawName = "";
    try {
      rawName = decodeURIComponent(url.pathname.slice("/uploads/".length));
    } catch {
      return Response.json({ success: false, error: "Invalid media key" }, { status: 400, headers: CORS });
    }
    const safeKey = normalizeStorageKey(rawName);
    const mimeType = safeKey ? getSafeServeMimeType(safeKey) : null;
    if (!safeKey || !mimeType) {
      return Response.json({ success: false, error: "Unsupported or invalid media key" }, { status: 403, headers: CORS });
    }

    await loadDbState();
    await loadAuthRoles();
    const resolved = resolveMediaForStorageKey(safeKey);
    if (!resolved.found) {
      return Response.json(
        { success: false, error: "Media file not found or has been deleted" },
        { status: 404, headers: { ...CORS, ...UPLOAD_SECURITY_HEADERS, "Cache-Control": "private, no-store" } }
      );
    }

    const { isPrivate, ownerId, mediaId, tokenVersion } = resolved;
    if (isPrivate) {
      const signedToken = url.searchParams.get("st");
      let authorized = verifySignedUploadToken(safeKey, signedToken, tokenVersion, mediaId);

      if (!authorized) {
        const apiKey = request.headers.get("x-api-key") || url.searchParams.get("apiKey") || url.searchParams.get("api_key");
        const authHeader = request.headers.get("authorization");
        const tokenOrKey = apiKey?.trim() || (authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "");
        if (tokenOrKey) {
          const user = await resolveUserFromAuth(tokenOrKey);
          if (user && (user.role === "admin" || (ownerId && user.id === ownerId))) {
            authorized = true;
          }
        }
      }

      if (!authorized) {
        return Response.json(
          { success: false, error: "Access denied: Private media file requires authorization" },
          { status: 403, headers: { ...CORS, ...UPLOAD_SECURITY_HEADERS, "Cache-Control": "private, no-store" } }
        );
      }
    }

    const cacheControl = "private, no-store";

    if (useSupabase && bucket) {
      try {
        const { data, error } = await bucket.createSignedUrl(safeKey, 60);
        if (!error && data?.signedUrl) {
          const proxied = await proxyStorageObject(request, data.signedUrl, process.env["SUPABASE_URL"] || "", mimeType);
          if (proxied.status !== 404) {
            return proxied;
          }
        }
      } catch {
        // Fall back to local disk if Supabase storage is unreachable (e.g. HTTP 530)
      }
    }

    const localPath = resolveContainedPath(LOCAL_UPLOADS_DIR, safeKey);
    if (!localPath || !fs.existsSync(localPath)) {
      return Response.json({ success: false, error: "Media file not found" }, { status: 404, headers: CORS });
    }
    const stat = fs.statSync(localPath);
    const totalSize = stat.size;
    const rangeHeader = request.headers.get("range");
    const parsed = parseByteRange(rangeHeader, totalSize);
    const commonHeaders: Record<string, string> = {
      ...CORS,
      ...UPLOAD_SECURITY_HEADERS,
      "Content-Type": mimeType,
      "Accept-Ranges": "bytes",
      "Cache-Control": cacheControl,
    };

    if (parsed.status === 416) {
      return new Response(null, {
        status: 416,
        headers: {
          ...commonHeaders,
          "Content-Range": `bytes */${totalSize}`,
        },
      });
    }

    const chunkLen = totalSize === 0 ? 0 : (parsed.end - parsed.start + 1);
    if (request.method === "HEAD") {
      return new Response(null, {
        status: parsed.status,
        headers: {
          ...commonHeaders,
          "Content-Length": String(chunkLen),
          ...(parsed.status === 206 ? { "Content-Range": `bytes ${parsed.start}-${parsed.end}/${totalSize}` } : {}),
        },
      });
    }

    const bodyStream = totalSize === 0
      ? new Uint8Array(0)
      : (Readable.toWeb(fs.createReadStream(localPath, { start: parsed.start, end: parsed.end })) as ReadableStream);

    return new Response(bodyStream, {
      status: parsed.status,
      headers: {
        ...commonHeaders,
        "Content-Length": String(chunkLen),
        ...(parsed.status === 206 ? { "Content-Range": `bytes ${parsed.start}-${parsed.end}/${totalSize}` } : {}),
      },
    });
  }

  const readUploadBuffer = async (name: string): Promise<Uint8Array> => {
    const key = normalizeStorageKey(name);
    if (!key) throw new Error("Invalid media storage key");
    if (useSupabase && bucket) {
      try {
        const { data, error } = await bucket.download(key);
        if (!error && data) {
          return new Uint8Array(await data.arrayBuffer());
        }
      } catch {
        // Fall back to local disk if Supabase storage is unreachable
      }
    }
    const localPath = resolveContainedPath(LOCAL_UPLOADS_DIR, key);
    if (!localPath || !fs.existsSync(localPath)) {
      throw new Error(`Media file not found: ${key}`);
    }
    return new Uint8Array(fs.readFileSync(localPath));
  };

  const writeUploadBufferLocally = (key: string, value: Uint8Array | Buffer | string) => {
    const localPath = resolveContainedPath(LOCAL_UPLOADS_DIR, key);
    if (!localPath) throw new Error("Upload path escaped storage root");
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    if (typeof value === "string") {
      fs.writeFileSync(localPath, value, "utf-8");
    } else {
      fs.writeFileSync(localPath, Buffer.from(value));
    }
  };

  const SUPABASE_DIRECT_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
  const MAX_UPLOAD_CHUNKS = 50_000;

  const saveUploadBuffer = async (name: string, value: Uint8Array | Buffer | string, type: string): Promise<void> => {
    const key = normalizeStorageKey(name);
    if (!key || !isSupportedServeKey(key)) throw new Error("Invalid or unsupported media storage key");
    const byteLength =
      typeof value === "string"
        ? Buffer.byteLength(value, "utf-8")
        : value.byteLength;
    if (byteLength > MAX_UPLOAD_FILE_BYTES) {
      throw new Error("Uploaded media payload exceeds size limit");
    }
    if (useSupabase && bucket && byteLength <= SUPABASE_DIRECT_UPLOAD_MAX_BYTES) {
      try {
        const body = typeof value === "string" ? value : new Blob([new Uint8Array(value)], { type });
        const { error } = await bucket.upload(key, body, { contentType: type, upsert: true });
        if (!error) return;
        console.warn("[MastiBase] Supabase asset upload failed, using local fallback:", error.message);
      } catch (err: any) {
        console.warn("[MastiBase] Supabase asset upload threw, using local fallback:", err?.message || err);
      }
    }
    writeUploadBufferLocally(key, value);
  };

  const resolveLocalUploadPath = (name: string): string | null => {
    const key = normalizeStorageKey(name);
    if (!key) return null;
    const localPath = resolveContainedPath(LOCAL_UPLOADS_DIR, key);
    return localPath && fs.existsSync(localPath) ? localPath : null;
  };

  const saveUploadFile = async (name: string, sourceFilePath: string, type: string): Promise<number> => {
    const key = normalizeStorageKey(name);
    if (!key || !isSupportedServeKey(key)) throw new Error("Invalid or unsupported media storage key");
    const stat = fs.statSync(sourceFilePath);
    if (stat.size > MAX_UPLOAD_FILE_BYTES) {
      throw new Error("Uploaded media payload exceeds size limit");
    }
    if (useSupabase && bucket && stat.size <= SUPABASE_DIRECT_UPLOAD_MAX_BYTES) {
      try {
        const bytes = new Uint8Array(fs.readFileSync(sourceFilePath));
        const { error } = await bucket.upload(key, new Blob([bytes], { type }), { contentType: type, upsert: true });
        if (!error) return stat.size;
        console.warn("[MastiBase] Supabase file upload failed, using local fallback:", error.message);
      } catch (err: any) {
        console.warn("[MastiBase] Supabase file upload threw, using local fallback:", err?.message || err);
      }
    }
    const localPath = resolveContainedPath(LOCAL_UPLOADS_DIR, key);
    if (!localPath) throw new Error("Upload path escaped storage root");
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    if (path.resolve(sourceFilePath) !== path.resolve(localPath)) {
      fs.copyFileSync(sourceFilePath, localPath);
    }
    return stat.size;
  };

  const storageBridge: ServerStorageBridge = {
    readUploadBuffer,
    saveUploadBuffer,
    resolveLocalUploadPath,
    saveUploadFile,
    patchMediaRecord: async (mediaId: string, patch: Record<string, any>) => {
      return runWithWriteLock(async () => {
        let allowSupabaseWrite = true;
        if (useSupabase && supabaseAdmin) {
          const { data: row, error: loadError } = await supabaseAdmin
            .from("app_state")
            .select("data")
            .eq("id", 1)
            .maybeSingle();
          if (loadError) {
            allowSupabaseWrite = false;
            console.error("[MastiBase] Failed to refresh state during background quality save:", loadError.message);
          } else if (row?.data) {
            db.__hydrate(row.data);
          }
        }

        const current = db.getMediaById(mediaId);
        if (!current) return null;

        const mergedPatch: Record<string, any> = { ...patch };
        if (patch["qualityFiles"]) {
          mergedPatch["qualityFiles"] = { ...(current.qualityFiles || {}), ...patch["qualityFiles"] };
        }
        if (patch["qualitySizes"]) {
          mergedPatch["qualitySizes"] = { ...(current.qualitySizes || {}), ...patch["qualitySizes"] };
        }
        if (patch["hlsFiles"]) {
          mergedPatch["hlsFiles"] = { ...(current.hlsFiles || {}), ...patch["hlsFiles"] };
        }

        const updated = db.updateMediaFile(mediaId, mergedPatch as any);
        if (db.__dirty) {
          if (useSupabase && supabaseAdmin) {
            if (allowSupabaseWrite) {
              const { error } = await supabaseAdmin
                .from("app_state")
                .upsert({ id: 1, data: db.__snapshot() as any, updated_at: new Date().toISOString() });
              if (error) console.error("[MastiBase] Failed to save background quality state:", error.message);
            }
          } else {
            persistLocalStateFile();
          }
          db.__dirty = false;
        }
        return updated;
      });
    },
  };

  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
  if (!headers["host"]) {
    headers["host"] = url.host;
  }
  if (!headers["x-forwarded-proto"]) {
    headers["x-forwarded-proto"] = url.protocol.replace(":", "");
  }

  const query: Record<string, any> = {};
  url.searchParams.forEach((v, k) => {
    if (k in query) query[k] = ([] as any[]).concat(query[k], v);
    else query[k] = v;
  });

  let body: any = {};
  let formData: FormData | undefined;
  const ct = headers["content-type"] || "";
  if (!["GET", "HEAD"].includes(request.method)) {
    try {
      if (ct.includes("application/json")) body = await request.json();
      else if (ct.includes("multipart/form-data") || ct.includes("application/x-www-form-urlencoded")) {
        formData = await request.formData();
        formData.forEach((v, k) => {
          if (typeof v === "string") body[k] = k in body ? ([] as any[]).concat(body[k], v) : v;
        });
      } else {
        const t = await request.text();
        if (t) { try { body = JSON.parse(t); } catch { body = t; } }
      }
    } catch {
      body = {};
    }
  }

  const isReadOnly = request.method === "GET" || request.method === "HEAD";

  const executeWithDb = async (): Promise<Response> => {
    const allowSupabaseWrite = await loadDbState();
    await loadAuthRoles();
    schedulePendingVideosSweep(storageBridge);

    const req: any = {
      method: request.method,
      url: url.pathname + url.search,
      originalUrl: url.pathname + url.search,
      path: url.pathname,
      baseUrl: "",
      query,
      params: {},
      body,
      headers,
      protocol: headers["x-forwarded-proto"],
      hostname: url.hostname,
      ip: headers["cf-connecting-ip"] || headers["x-forwarded-for"] || "",
      _formData: formData,
      get(n: string) { return headers[n.toLowerCase()]; },
      header(n: string) { return headers[n.toLowerCase()]; },
      _saveUpload: async (name: string, file: File, type: string) => {
        const key = normalizeStorageKey(name);
        const normalizedMime = normalizeUploadedMime(type);
        if (!key || !isSupportedServeKey(key) || !normalizedMime || normalizedMime === "application/octet-stream") {
          throw new Error("Unsupported or unsafe upload file type");
        }
        if (typeof file?.size === "number" && file.size > MAX_UPLOAD_FILE_BYTES) {
          throw new Error("Uploaded file exceeds size limit");
        }
        const headBytes = new Uint8Array(await file.slice(0, 512).arrayBuffer());
        const sigCheck = validateUploadedFileBytes(key, headBytes);
        if (!sigCheck.ok) {
          throw new Error(sigCheck.error);
        }
        if (typeof file?.size === "number" && file.size > SUPABASE_DIRECT_UPLOAD_MAX_BYTES && typeof file.stream === "function") {
          const localPath = resolveContainedPath(LOCAL_UPLOADS_DIR, key);
          if (!localPath) throw new Error("Upload path escaped storage root");
          fs.mkdirSync(path.dirname(localPath), { recursive: true });
          const tmpPath = `${localPath}.part.${Date.now()}`;
          try {
            await pipeline(Readable.fromWeb(file.stream() as any), fs.createWriteStream(tmpPath));
            fs.renameSync(tmpPath, localPath);
            return;
          } catch (err) {
            try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
            throw err;
          }
        }
        const ab = await file.arrayBuffer();
        const bytes = new Uint8Array(ab);
        if (bytes.byteLength > MAX_UPLOAD_FILE_BYTES) {
          throw new Error("Uploaded file exceeds size limit");
        }
        if (useSupabase && bucket && bytes.byteLength <= SUPABASE_DIRECT_UPLOAD_MAX_BYTES) {
          try {
            const { error } = await bucket.upload(key, new Blob([bytes], { type: normalizedMime }), {
              contentType: normalizedMime,
              upsert: true,
            });
            if (!error) return;
            console.warn("[MastiBase] Supabase file upload failed, falling back to local storage:", error.message);
          } catch (err: any) {
            console.warn("[MastiBase] Supabase file upload threw, falling back to local storage:", err?.message || err);
          }
        }
        writeUploadBufferLocally(key, bytes);
      },
      _saveUploadBuffer: saveUploadBuffer,
      _readUploadBuffer: readUploadBuffer,
      _readUploadText: async (name: string) => {
        const bytes = await readUploadBuffer(name);
        return new TextDecoder().decode(bytes);
      },
      _saveUploadChunk: async (uploadId: string, chunkIndex: number, totalChunks: number, bytes: Uint8Array) => {
        const badReq = (msg: string, code = 400) => {
          const e: any = new Error(msg);
          e.statusCode = code;
          return e;
        };
        if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
          throw badReq("Invalid uploadId");
        }
        if (!Number.isInteger(chunkIndex) || !Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > MAX_UPLOAD_CHUNKS || chunkIndex < 0 || chunkIndex >= totalChunks) {
          throw badReq("Invalid chunk index or totalChunks");
        }
        if (bytes.byteLength === 0 || bytes.byteLength > 16 * 1024 * 1024) {
          throw badReq("Invalid chunk size", bytes.byteLength > 16 * 1024 * 1024 ? 413 : 400);
        }
        const chunkRelPath = `${uploadId}/part_${chunkIndex}`;
        const chunkPath = resolveContainedPath(LOCAL_CHUNKS_DIR, chunkRelPath);
        if (!chunkPath) throw badReq("Chunk path escaped storage root");
        fs.mkdirSync(path.dirname(chunkPath), { recursive: true });
        fs.writeFileSync(chunkPath, Buffer.from(bytes));
      },
      _assembleUploadChunks: async (uploadId: string, totalChunks: number, storedName: string, mimeType: string) => {
        const badReq = (msg: string, code = 400) => {
          const e: any = new Error(msg);
          e.statusCode = code;
          return e;
        };
        if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
          throw badReq("Invalid uploadId");
        }
        if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > MAX_UPLOAD_CHUNKS) {
          throw badReq("Invalid totalChunks");
        }
        const key = normalizeStorageKey(storedName);
        const normalizedMime = normalizeUploadedMime(mimeType);
        if (!key || !isSupportedServeKey(key) || !normalizedMime || normalizedMime === "application/octet-stream") {
          throw badReq("Unsupported or unsafe upload file type");
        }
        const chunkDir = resolveContainedPath(LOCAL_CHUNKS_DIR, uploadId);
        if (!chunkDir) throw badReq("Chunk dir escaped storage root");

        const partPaths: string[] = [];
        let totalSize = 0;
        const headChunks: Buffer[] = [];
        let headLen = 0;

        for (let i = 0; i < totalChunks; i++) {
          const partPath = resolveContainedPath(LOCAL_CHUNKS_DIR, `${uploadId}/part_${i}`);
          if (!partPath || !fs.existsSync(partPath)) {
            throw badReq(`Missing upload chunk ${i + 1} of ${totalChunks}`);
          }
          const st = fs.statSync(partPath);
          totalSize += st.size;
          if (totalSize > MAX_UPLOAD_FILE_BYTES) {
            try { fs.rmSync(chunkDir, { recursive: true, force: true }); } catch {}
            throw badReq("Uploaded file exceeds size limit", 413);
          }
          if (headLen < 512 && st.size > 0) {
            const need = Math.min(512 - headLen, st.size);
            const sliceBuf = Buffer.alloc(need);
            const fd = fs.openSync(partPath, "r");
            try {
              const read = fs.readSync(fd, sliceBuf, 0, need, 0);
              if (read > 0) {
                headChunks.push(sliceBuf.subarray(0, read));
                headLen += read;
              }
            } finally {
              fs.closeSync(fd);
            }
          }
          partPaths.push(partPath);
        }

        const headBuf = Buffer.concat(headChunks, headLen);
        const sigCheck = validateUploadedFileBytes(key, new Uint8Array(headBuf.buffer, headBuf.byteOffset, headBuf.byteLength));
        if (!sigCheck.ok) {
          try { fs.rmSync(chunkDir, { recursive: true, force: true }); } catch {}
          throw badReq(sigCheck.error);
        }

        const localPath = resolveContainedPath(LOCAL_UPLOADS_DIR, key);
        if (!localPath) {
          try { fs.rmSync(chunkDir, { recursive: true, force: true }); } catch {}
          throw new Error("Upload path escaped storage root");
        }
        fs.mkdirSync(path.dirname(localPath), { recursive: true });
        const tmpTargetPath = `${localPath}.assembling.${Date.now()}`;
        const outFd = fs.openSync(tmpTargetPath, "w");
        try {
          for (const partPath of partPaths) {
            const partBuf = fs.readFileSync(partPath);
            let offset = 0;
            while (offset < partBuf.byteLength) {
              offset += fs.writeSync(outFd, partBuf, offset, partBuf.byteLength - offset);
            }
          }
        } catch (err) {
          try { fs.closeSync(outFd); } catch {}
          try { if (fs.existsSync(tmpTargetPath)) fs.unlinkSync(tmpTargetPath); } catch {}
          throw err;
        }
        fs.closeSync(outFd);
        fs.renameSync(tmpTargetPath, localPath);

        if (useSupabase && bucket && totalSize <= SUPABASE_DIRECT_UPLOAD_MAX_BYTES) {
          try {
            const fullBytes = new Uint8Array(fs.readFileSync(localPath));
            const { error } = await bucket.upload(key, new Blob([fullBytes], { type: normalizedMime }), {
              contentType: normalizedMime,
              upsert: true,
            });
            if (error) {
              console.warn("[MastiBase] Supabase chunked upload failed, serving from local disk:", error.message);
            }
          } catch (err: any) {
            console.warn("[MastiBase] Supabase chunked upload threw, serving from local disk:", err?.message || err);
          }
        }

        try { fs.rmSync(chunkDir, { recursive: true, force: true }); } catch {}
        const diskBlob = typeof (fs as any).openAsBlob === "function"
          ? await (fs as any).openAsBlob(localPath, { type: normalizedMime })
          : new Blob([new Uint8Array(fs.readFileSync(localPath))], { type: normalizedMime });
        return {
          size: totalSize,
          blob: diskBlob,
        };
      },
      _scheduleAutoQuality: (mediaId: string) => scheduleServerAutoQuality(mediaId, storageBridge),
      _sweepPendingAutoQuality: () => schedulePendingVideosSweep(storageBridge),
    };
    const res = createRes();

    const result: any = await (app as any).handle(req, res);
    if (!res.ended) {
      if (result?.err) {
        console.error("[MastiBase] Unhandled error:", result.err);
        const status = Number(result.err?.statusCode || result.err?.status) || 400;
        res.status(status >= 400 && status < 600 ? status : 500).json({
          success: false,
          error: result.err?.message || "Server error",
        });
      } else {
        res.status(404).json({ success: false, error: "Endpoint not found" });
      }
    }

    if (db.__dirty) {
      const deletedKeys = db.consumeDeletedUploadKeys();
      if (deletedKeys.length > 0) {
        if (useSupabase && bucket) {
          try {
            await bucket.remove(deletedKeys);
          } catch (err) {
            console.warn("[MastiBase] Failed to remove deleted upload keys from cloud storage:", err);
          }
        }
        for (const k of deletedKeys) {
          const p = resolveContainedPath(LOCAL_UPLOADS_DIR, k);
          if (p && fs.existsSync(p)) {
            try { fs.unlinkSync(p); } catch {}
          }
        }
      }
      if (useSupabase && supabaseAdmin && allowSupabaseWrite) {
        try {
          const { error } = await supabaseAdmin
            .from("app_state")
            .upsert({ id: 1, data: db.__snapshot() as any, updated_at: new Date().toISOString() });
          if (error) {
            console.warn("[MastiBase] Failed to save data to Supabase, persisting locally:", error.message);
            persistLocalStateFile();
          }
        } catch (err: any) {
          console.warn("[MastiBase] Supabase save threw, persisting locally:", err?.message || err);
          persistLocalStateFile();
        }
      } else {
        persistLocalStateFile();
      }
      db.__dirty = false;
    }

    const out = new Headers(res.headers);
    Object.entries(CORS).forEach(([k, v]) => { if (!out.has(k)) out.set(k, v); });
    const isHlsOrStreamRoute =
      url.pathname.startsWith("/api/v1/hls/") ||
      url.pathname.startsWith("/api/hls/") ||
      url.pathname.startsWith("/api/v1/media/stream/") ||
      url.pathname.startsWith("/api/media/stream/");
    if (!url.pathname.startsWith("/uploads/") && !isHlsOrStreamRoute) {
      out.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      out.set("Pragma", "no-cache");
      out.set("Expires", "0");
    }
    return new Response(request.method === "HEAD" ? null : res.body, { status: res.statusCode, headers: out });
  };

  if (isReadOnly) {
    // Ensure GET waits for any in-flight write commit so latest social/profile data is returned.
    await writeTail;
    return executeWithDb();
  }

  return runWithWriteLock(executeWithDb);
}
