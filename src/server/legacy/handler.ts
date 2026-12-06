// Bridges an incoming web Request to the original MastiBase Express-style app.
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import app from "./app";
import { db } from "./db";
import { resolveUserFromAuth, verifySignedUploadToken } from "./middleware/auth";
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
const LOCAL_STATE_FILE = "/tmp/mastibase_state.json";
let localHydrated = false;
let writeTail: Promise<void> = Promise.resolve();

function runWithWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeTail.then(fn, fn);
  writeTail = next.then(() => undefined, () => undefined);
  return next;
}

function hasSupabaseAdminEnv(): boolean {
  return Boolean(process.env["SUPABASE_URL"] && process.env["SUPABASE_SERVICE_ROLE_KEY"]);
}

function persistLocalStateFile() {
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

export async function handleLegacy(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const url = new URL(request.url);
  const useSupabase = hasSupabaseAdminEnv();

  let bucket: any = null;
  let supabaseAdmin: any = null;
  if (useSupabase) {
    const mod = await import("@/integrations/supabase/client.server");
    supabaseAdmin = mod.supabaseAdmin;
    bucket = supabaseAdmin.storage.from("uploads");
  }

  const loadDbState = async (): Promise<boolean> => {
    let allowSupabaseWrite = true;
    if (useSupabase && supabaseAdmin) {
      const { data: row, error: loadError } = await supabaseAdmin
        .from("app_state")
        .select("data")
        .eq("id", 1)
        .maybeSingle();

      if (loadError) {
        allowSupabaseWrite = false;
        console.error("[MastiBase] Failed to load app_state from Supabase:", loadError.message);
      } else {
        db.__dirty = false;
        if (row?.data) {
          db.__hydrate(row.data);
        }
      }
    } else {
      if (!localHydrated) {
        localHydrated = true;
        if (fs.existsSync(LOCAL_STATE_FILE)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(LOCAL_STATE_FILE, "utf-8"));
            db.__hydrate(parsed);
          } catch {
            // Use default seeded db state
          }
        }
      }
      db.__dirty = false;
    }
    return allowSupabaseWrite;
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

    const cacheControl = isPrivate ? "private, no-store" : "public, max-age=86400";

    if (useSupabase && bucket) {
      const { data, error } = await bucket.createSignedUrl(safeKey, isPrivate ? 60 * 15 : 60 * 60 * 24 * 7);
      if (error || !data?.signedUrl) {
        return Response.json({ success: false, error: "Media file not found" }, { status: 404, headers: CORS });
      }
      try {
        const signedOrigin = new URL(data.signedUrl).origin;
        const expectedOrigin = new URL(process.env["SUPABASE_URL"] || "").origin;
        if (!data.signedUrl.startsWith("https://") || signedOrigin !== expectedOrigin) {
          return Response.json({ success: false, error: "Unsafe storage redirect blocked" }, { status: 403, headers: CORS });
        }
      } catch {
        return Response.json({ success: false, error: "Invalid storage redirect URL" }, { status: 403, headers: CORS });
      }
      return new Response(null, {
        status: 302,
        headers: {
          ...CORS,
          ...UPLOAD_SECURITY_HEADERS,
          Location: data.signedUrl,
          "Cache-Control": isPrivate ? "private, no-store" : "public, max-age=3600",
        },
      });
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
      const { data, error } = await bucket.download(key);
      if (error || !data) throw new Error(error?.message || "Media file not found in cloud storage");
      return new Uint8Array(await data.arrayBuffer());
    }
    const localPath = resolveContainedPath(LOCAL_UPLOADS_DIR, key);
    if (!localPath || !fs.existsSync(localPath)) {
      throw new Error(`Media file not found: ${key}`);
    }
    return new Uint8Array(fs.readFileSync(localPath));
  };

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
    if (useSupabase && bucket) {
      const body = typeof value === "string" ? value : new Blob([new Uint8Array(value)], { type });
      const { error } = await bucket.upload(key, body, { contentType: type, upsert: true });
      if (error) throw new Error(`Asset upload failed: ${error.message}`);
      return;
    }
    const localPath = resolveContainedPath(LOCAL_UPLOADS_DIR, key);
    if (!localPath) throw new Error("Upload path escaped storage root");
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    if (typeof value === "string") {
      fs.writeFileSync(localPath, value, "utf-8");
    } else {
      fs.writeFileSync(localPath, Buffer.from(value));
    }
  };

  const storageBridge: ServerStorageBridge = {
    readUploadBuffer,
    saveUploadBuffer,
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
  headers["host"] = url.host;
  headers["x-forwarded-proto"] = url.protocol.replace(":", "");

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
        const ab = await file.arrayBuffer();
        const bytes = new Uint8Array(ab);
        if (bytes.byteLength > MAX_UPLOAD_FILE_BYTES) {
          throw new Error("Uploaded file exceeds size limit");
        }
        const sigCheck = validateUploadedFileBytes(key, bytes);
        if (!sigCheck.ok) {
          throw new Error(sigCheck.error);
        }
        if (useSupabase && bucket) {
          const { error } = await bucket.upload(key, new Blob([bytes], { type: normalizedMime }), {
            contentType: normalizedMime,
            upsert: true,
          });
          if (error) throw new Error(`Upload failed: ${error.message}`);
          return;
        }
        const localPath = resolveContainedPath(LOCAL_UPLOADS_DIR, key);
        if (!localPath) throw new Error("Upload path escaped storage root");
        fs.mkdirSync(path.dirname(localPath), { recursive: true });
        fs.writeFileSync(localPath, Buffer.from(bytes));
      },
      _saveUploadBuffer: saveUploadBuffer,
      _readUploadBuffer: readUploadBuffer,
      _readUploadText: async (name: string) => {
        const bytes = await readUploadBuffer(name);
        return new TextDecoder().decode(bytes);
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
      if (useSupabase && supabaseAdmin) {
        if (allowSupabaseWrite) {
          const { error } = await supabaseAdmin
            .from("app_state")
            .upsert({ id: 1, data: db.__snapshot() as any, updated_at: new Date().toISOString() });
          if (error) console.error("[MastiBase] Failed to save data:", error.message);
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
