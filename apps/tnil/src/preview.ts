// The preview: depgraph's static viewer behind a small node:http server.
// It serves the graph view only: GET and HEAD of `/` and of the .html, .js and .css files directly in the
// viewer directory. Everything else (graph.json, architecture.json, sub-paths, encoded names) is 404.
// `metrics.js` is answered with an empty script, which hides the viewer's Full report page, and
// `styles.css` gets one appended rule that hides the "All metrics in the full report" link.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { TnilError, type Preview, type PreviewOptions } from './contract.ts';

export const DEFAULT_PORT = 7317;

/** Appended to styles.css: hides the link to the Full report page, which is not served. */
export const HIDE_REPORT_RULE = '[data-act="areport"]{display:none}';

const TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
};

/** A plain file name directly in the viewer directory: no slash, no percent sign, no leading dot. */
const SERVED = /^\/([A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:html|js|css))$/;

export async function startPreview(o: PreviewOptions): Promise<Preview> {
    const dir = path.resolve(o.dir);
    if (!(await isPlainFile(path.join(dir, 'index.html')))) {
        throw new TnilError(`preview: no index.html in ${dir}`, 1);
    }
    const server = createServer((req, res) => {
        handle(dir, req, res).catch(() => {
            if (!res.headersSent) send(res, req, 500, 'text/plain; charset=utf-8', 'Internal error\n');
            else res.destroy();
        });
    });

    let port: number;
    if (o.port === null) {
        try {
            port = await listen(server, DEFAULT_PORT, o.host);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw listenError(e, o.host, DEFAULT_PORT);
            port = await listen(server, 0, o.host).catch((e2) => { throw listenError(e2, o.host, 0); });
        }
    } else {
        port = await listen(server, o.port, o.host).catch((e) => { throw listenError(e, o.host, o.port!); });
    }

    let closing: Promise<void> | null = null;
    return {
        url: `http://${urlHost(o.host)}:${port}/`,
        host: o.host,
        port,
        close() {
            closing ??= new Promise<void>((resolve) => {
                server.close(() => resolve());
                server.closeAllConnections();
            });
            return closing;
        },
    };
}

async function handle(dir: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        send(res, req, 405, 'text/plain; charset=utf-8', 'Method not allowed\n');
        return;
    }
    const raw = req.url ?? '';
    const q = raw.indexOf('?');
    const pathname = q === -1 ? raw : raw.slice(0, q);
    const name = pathname === '/' ? 'index.html' : SERVED.exec(pathname)?.[1];
    if (!name) return notFound(res, req);

    const type = TYPES[path.extname(name)];
    if (name === 'metrics.js') {
        send(res, req, 200, type, '');
        return;
    }
    const file = path.join(dir, name);
    if (!(await isPlainFile(file))) return notFound(res, req);
    let body: Buffer;
    try {
        body = await readFile(file);
    } catch {
        return notFound(res, req);
    }
    if (name === 'styles.css') body = Buffer.concat([body, Buffer.from(`\n${HIDE_REPORT_RULE}\n`)]);
    send(res, req, 200, type, body);
}

function notFound(res: ServerResponse, req: IncomingMessage): void {
    send(res, req, 404, 'text/plain; charset=utf-8', 'Not found\n');
}

function send(res: ServerResponse, req: IncomingMessage, status: number, type: string, body: string | Buffer): void {
    const buf = typeof body === 'string' ? Buffer.from(body) : body;
    res.writeHead(status, {
        'Content-Type': type,
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
}

/** A regular file, not a symlink, so nothing outside the viewer directory can be reached through one. */
async function isPlainFile(file: string): Promise<boolean> {
    try {
        return (await lstat(file)).isFile();
    } catch {
        return false;
    }
}

function listen(server: Server, port: number, host: string): Promise<number> {
    return new Promise((resolve, reject) => {
        const onError = (e: Error) => {
            server.off('listening', onListening);
            reject(e);
        };
        const onListening = () => {
            server.off('error', onError);
            const addr = server.address();
            resolve(typeof addr === 'object' && addr ? addr.port : port);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
    });
}

function listenError(e: unknown, host: string, port: number): TnilError {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EADDRINUSE') return new TnilError(`preview: port ${port} on ${host} is already in use; pick another with --port, or --port 0 for any free port`, 1);
    return new TnilError(`preview: cannot listen on ${host}:${port}: ${(e as Error).message}`, 1);
}

/** The address as it goes into a URL: IPv6 in brackets, the unspecified addresses as loopback. */
function urlHost(host: string): string {
    if (host === '0.0.0.0' || host === '') return '127.0.0.1';
    if (host === '::') return '[::1]';
    return host.includes(':') ? `[${host}]` : host;
}
