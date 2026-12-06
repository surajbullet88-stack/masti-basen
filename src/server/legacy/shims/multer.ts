import {
  isSupportedServeKey,
  MAX_UPLOAD_FILE_BYTES,
  MAX_UPLOAD_FILES,
  sanitizeUploadFilename,
  validateUploadedFileBytes,
} from "../services/uploadSafety";
import { normalizeStorageKey } from "../services/videoQuality";

// Multer-compatible middleware: reads multipart files from the request and saves them to storage.
export type FileFilterCallback = (err: any, accept?: boolean) => void;

type Opts = {
  storage?: any;
  fileFilter?: any;
  limits?: {
    fileSize?: number;
    files?: number;
  };
};

function multer(opts: Opts = {}) {
  const maxFileSize = opts.limits?.fileSize ?? MAX_UPLOAD_FILE_BYTES;
  const maxFiles = opts.limits?.files ?? MAX_UPLOAD_FILES;

  const run = (pick: (field: string) => boolean, mode: "single" | "many") =>
    async (req: any, _res: any, next: any) => {
      try {
        const fd: FormData | undefined = req._formData;
        if (!fd) return next();
        const out: any[] = [];
        for (const [field, value] of fd.entries()) {
          if (typeof value === "string" || !pick(field)) continue;
          const f = value as File;
          if (mode === "single" && out.length >= 1) {
            return next(new Error("Only one file may be uploaded for this field."));
          }
          if (out.length >= maxFiles) {
            return next(new Error(`Too many files uploaded. Maximum allowed per request is ${maxFiles}.`));
          }
          if (typeof f.size === "number" && f.size > maxFileSize) {
            return next(new Error(`Uploaded file exceeds maximum allowed size (${Math.round(maxFileSize / (1024 * 1024))} MB).`));
          }
          const file: any = {
            fieldname: field,
            originalname: f.name || "file",
            encoding: "7bit",
            mimetype: f.type || "application/octet-stream",
            size: f.size,
          };
          if (opts.fileFilter) {
            const res = await new Promise<{ err: any; ok: boolean }>((r) =>
              opts.fileFilter(req, file, (err: any, ok?: boolean) => r({ err, ok: ok !== false })),
            );
            if (res.err) return next(res.err);
            if (!res.ok) continue;
          }
          let name = sanitizeUploadFilename(file.originalname, "mb");
          if (opts.storage?.filename) {
            name = await new Promise<string>((r, j) =>
              opts.storage.filename(req, file, (e: any, n: string) => (e ? j(e) : r(n))),
            );
          }
          const safeKey = normalizeStorageKey(name);
          if (!safeKey || safeKey.includes("/") || !isSupportedServeKey(safeKey)) {
            return next(new Error("Invalid or unsafe upload filename."));
          }
          const headBytes = new Uint8Array(await f.slice(0, 512).arrayBuffer());
          const sigCheck = validateUploadedFileBytes(safeKey, headBytes);
          if (!sigCheck.ok) {
            return next(new Error(sigCheck.error));
          }
          await req._saveUpload(safeKey, f, file.mimetype);
          file.filename = safeKey;
          file.destination = "/tmp/mastibase-uploads";
          file.path = `/tmp/mastibase-uploads/${safeKey}`;
          file._file = f;
          out.push(file);
        }
        if (mode === "single") req.file = out[0];
        else req.files = out;
        next();
      } catch (e) {
        next(e);
      }
    };
  return {
    any: () => run(() => true, "many"),
    single: (n: string) => run((f) => f === n, "single"),
    array: (n: string) => run((f) => f === n, "many"),
    fields: (list: { name: string }[]) => run((f) => list.some((l) => l.name === f), "many"),
    none: () => (_q: any, _s: any, n: any) => n(),
  };
}
multer.diskStorage = (o: any) => o;
multer.memoryStorage = () => ({});
export default multer;
