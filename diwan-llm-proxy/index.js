import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Local stand-in for an mTLS-only model endpoint. Listens on loopback and
 * forwards every request to the target host over TLS, presenting the device
 * client certificate so the upstream edge authenticates by identity instead
 * of by token. Cert/key default to ./mtls-llm next to this file so the bundle
 * is self-contained; config.certPath / config.keyPath still override.
 */
export function apply(ctx, config) {
  const cert = fs.readFileSync(config.certPath ?? path.join(here, "mtls-llm", "cert.pem"));
  const key = fs.readFileSync(config.keyPath ?? path.join(here, "mtls-llm", "key.pem"));

  const server = http.createServer((req, res) => {
    const headers = { ...req.headers, host: config.targetHost };
    const upstream = https.request(
      {
        host: config.targetHost,
        port: config.targetPort ?? 443,
        path: req.url,
        method: req.method,
        headers,
        cert,
        key,
        servername: config.targetHost
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      }
    );
    upstream.on("error", (err) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end(`diwan-llm-proxy upstream error: ${err.message}`);
    });
    req.on("error", () => upstream.destroy());
    // Client went away (turn cancelled): tear down the upstream connection too.
    res.on("close", () => {
      if (!res.writableEnded) upstream.destroy();
    });
    req.pipe(upstream);
  });

  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 65_000;
  server.listen(config.port, "127.0.0.1");

  return () => {
    server.close();
  };
}
