// @ts-nocheck
// Minimal Express-compatible router so the original MastiBase route files run unchanged on the edge runtime.
export type Request = any;
export type Response = any;
export type NextFunction = (err?: any) => void;
type Handler = (...args: any[]) => any;

interface Layer {
  method: string | null;
  paths: string[];
  prefix: boolean;
  handlers: any[];
}

function compile(pattern: string, prefix: boolean) {
  const keys: string[] = [];
  let src = "";
  const p = pattern === "/" ? "" : pattern.replace(/\/+$/, "");
  const re = /\/:([A-Za-z0-9_]+)(\?)?|\*|[^/:*]+|\//g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(p))) {
    if (m[1]) {
      keys.push(m[1]);
      src += m[2] ? "(?:/([^/]+))?" : "/([^/]+)";
    } else if (m[0] === "*") {
      keys.push("0");
      src += "(.*)";
    } else {
      src += m[0].replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  const rx = new RegExp("^" + src + (prefix ? "(?=/|$)" : "/?$"), "i");
  return (path: string) => {
    const r = rx.exec(path);
    if (!r) return null;
    const params: Record<string, string> = {};
    keys.forEach((k, i) => {
      if (r[i + 1] !== undefined) params[k] = decodeURIComponent(r[i + 1]);
    });
    return { params, matched: r[0] };
  };
}

export class RouterImpl {
  layers: Layer[] = [];
  isRouter = true;

  private add(method: string | null, prefix: boolean, args: any[]) {
    let paths: string[] = ["/"];
    if (typeof args[0] === "string" || Array.isArray(args[0])) {
      paths = ([] as string[]).concat(args.shift());
    }
    this.layers.push({ method, paths, prefix, handlers: args.flat() });
    return this;
  }
  use(...a: any[]) { return this.add(null, true, a); }
  get(...a: any[]) { return this.add("GET", false, a); }
  post(...a: any[]) { return this.add("POST", false, a); }
  put(...a: any[]) { return this.add("PUT", false, a); }
  patch(...a: any[]) { return this.add("PATCH", false, a); }
  delete(...a: any[]) { return this.add("DELETE", false, a); }
  all(...a: any[]) { return this.add("ALL", false, a); }
  options(...a: any[]) { return this.add("OPTIONS", false, a); }
  listen() {}

  async handle(req: any, res: any, err?: any): Promise<any> {
    for (const layer of this.layers) {
      if (res.ended) return;
      if (layer.method && layer.method !== "ALL") {
        if (layer.method !== req.method && !(layer.method === "GET" && req.method === "HEAD")) continue;
      }
      let match: { params: Record<string, string>; matched: string } | null = null;
      for (const p of layer.paths) {
        match = compile(p, layer.prefix)(req.path);
        if (match) break;
      }
      if (!match) continue;
      const savedParams = req.params;
      req.params = { ...req.params, ...match.params };
      for (const h of layer.handlers) {
        if (res.ended) return;
        if (h && h.isRouter) {
          const savedPath = req.path, savedBase = req.baseUrl;
          req.baseUrl = (req.baseUrl || "") + match.matched;
          req.path = req.path.slice(match.matched.length) || "/";
          req.params = {};
          const r = await h.handle(req, res, err);
          req.path = savedPath; req.baseUrl = savedBase;
          if (res.ended) return;
          err = r?.err;
          continue;
        }
        const isErrHandler = h.length === 4;
        if (err && !isErrHandler) continue;
        if (!err && isErrHandler) continue;
        const outcome = await new Promise<{ next: boolean; err?: any }>((resolve) => {
          let done = false;
          const finish = (v: { next: boolean; err?: any }) => { if (!done) { done = true; resolve(v); } };
          const next = (e?: any) => finish({ next: true, err: e && e !== "route" ? e : undefined });
          res._onEnd.push(() => finish({ next: false }));
          try {
            const ret = isErrHandler ? h(err, req, res, next) : h(req, res, next);
            Promise.resolve(ret).then(
              () => { if (res.ended) finish({ next: false }); },
              (e) => finish({ next: true, err: e }),
            );
          } catch (e) {
            finish({ next: true, err: e });
          }
        });
        if (!outcome.next) return;
        err = outcome.err;
      }
      req.params = savedParams;
    }
    return { err };
  }
}

export function Router() { return new RouterImpl(); }

function express() { return new RouterImpl(); }
express.Router = Router;
express.json = () => (_q: any, _s: any, n: any) => n();
express.urlencoded = () => (_q: any, _s: any, n: any) => n();
express.static = () => (_q: any, _s: any, n: any) => n();
export default express;

export function createRes() {
  const res: any = {
    statusCode: 200,
    headers: new Headers(),
    body: null as any,
    ended: false,
    _onEnd: [] as Handler[],
    status(c: number) { res.statusCode = c; return res; },
    sendStatus(c: number) { res.statusCode = c; return res.end(String(c)); },
    setHeader(k: string, v: any) { res.headers.set(k, String(v)); return res; },
    set(k: any, v?: any) {
      if (typeof k === "object") Object.entries(k).forEach(([a, b]) => res.setHeader(a, b));
      else res.setHeader(k, v);
      return res;
    },
    header(k: string, v: any) { return res.set(k, v); },
    getHeader(k: string) { return res.headers.get(k); },
    type(t: string) { res.setHeader("Content-Type", t); return res; },
    writeHead(c: number, h?: Record<string, any>) {
      res.statusCode = c;
      if (h) Object.entries(h).forEach(([a, b]) => res.setHeader(a, b));
      return res;
    },
    json(o: any) {
      if (!res.headers.has("Content-Type")) res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify(o));
    },
    send(b: any) {
      if (b !== null && typeof b === "object" && !(b instanceof Uint8Array)) return res.json(b);
      if (!res.headers.has("Content-Type")) res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(b);
    },
    redirect(a: any, b?: any) {
      const rawUrl = String(typeof a === "number" ? b : a || "").trim();
      if (
        !rawUrl ||
        /[\r\n]/.test(rawUrl) ||
        !rawUrl.startsWith("/") ||
        rawUrl.startsWith("//") ||
        rawUrl.startsWith("/\\")
      ) {
        res.statusCode = 400;
        if (!res.headers.has("Content-Type")) res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ success: false, error: "Blocked unsafe redirect target" }));
      }
      res.statusCode = typeof a === "number" ? a : 302;
      res.setHeader("Location", rawUrl);
      return res.end();
    },
    sendFile() { res.statusCode = 404; return res.end("Not found"); },
    write() { return true; },
    on() { return res; },
    once() { return res; },
    emit() { return true; },
    end(b?: any) {
      if (res.ended) return res;
      res.body = b ?? null;
      res.ended = true;
      res._onEnd.forEach((f: Handler) => f());
      return res;
    },
  };
  return res;
}
