# diwan-llm-proxy install package

Host plugin that gives a DSH device access to the LLM gateway at
`llm.diwan.opik.net` over mTLS without Tailscale. On start it opens
`127.0.0.1:18443` and forwards every request to `llm.diwan.opik.net:443`,
presenting the bundled client identity (CN=llm-mobile). Includes the cancel
disconnect fix: when the client aborts mid stream, the upstream connection is
torn down too.

Contents:

- bundle files at this level (package.json, index.js, cordis.patch.yml, locale/, icon.svg)
- `install/diwan-llm-proxy-1.0.0.tgz`: prepacked npm tarball for one-command install
- `mtls-llm/cert.pem`, `mtls-llm/key.pem`: client identity (source p12 password: `deepseek`)
- `provider/cordis-route.example.yml`: the provider route to merge into the profile

## Install (no agent needed)

Run these in proot. Adjust the profile name if yours is not `web`.

1. Place the identity:

   ```sh
   mkdir -p /root/.dsh/mtls-llm
   cp <this package>/mtls-llm/cert.pem <this package>/mtls-llm/key.pem /root/.dsh/mtls-llm/
   chmod 600 /root/.dsh/mtls-llm/key.pem
   ```

2. Install the plugin (one command; pnpm must exist in proot, if missing run
   `corepack enable pnpm` first):

   ```sh
   dsh plugin --profile web add "<abs path to this package>/install/diwan-llm-proxy-1.0.0.tgz"
   ```

   The command registers the dependency and enables the bundle row in one step.
   Unpacked directory works too: `dsh plugin --profile web add "<abs path to this package>"`.

3. Add the provider route. Open
   `/root/.dsh/profiles/web/cordis.patch.yml` and merge the block from
   `provider/cordis-route.example.yml` into the existing `llm-pi-ai` entry's
   `providers` map, next to your other routes. Do not replace other routes;
   this layer replaces whole configs, it never deep merges.

4. Add this ref to `refs:` in `/root/.dsh/.credentials.yaml`:

   ```yaml
   DIWAN_LLM_API_KEY: mtls
   ```

   It is a placeholder; the server overwrites the Authorization header with
   the real key before the request reaches the gateway.

5. Restart the harness (no hot reload).

## Verify

- In proot: `curl http://127.0.0.1:18443/v1/models` should return a JSON list
  containing `unsloth/Qwen3.8-27B-GGUF`. A 502 page from the proxy means the
  server is down or rejected the cert; a DNS error means the domain does not
  resolve here (see note).
- In the app: select model `diwanllm/unsloth/Qwen3.8-27B-GGUF` and send a message.

## DNS note

`llm.diwan.opik.net` resolves through the home router's DNS. If a device
cannot resolve it, add to `/etc/hosts`:

```
188.49.115.203 llm.diwan.opik.net
```

Caveat: DDNS can rotate the server IP and make the pin stale.

## Server side (already deployed, reference only)

The vhost lives in `storage/volumes/004-dyngress/caddy/UserCaddyfile` on the
server (gitignored, not shipped here). Repo references:

- Caddyfile with the mTLS pattern: https://github.com/MahmoudAlyuDeen/diwansync/blob/main/services/004-dyngress/Caddyfile
- Compose mounts `storage/keys` into the container at `/keys`: https://github.com/MahmoudAlyuDeen/diwansync/blob/main/services/004-dyngress/docker-compose.yml

## Security

The PEM pair is a device identity for this channel. Keep it out of git and do
not share it beyond your own devices.
