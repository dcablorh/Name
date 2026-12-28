# Testnet preview deployment

The checked-in Dockerfile uses Node 24.24.0 (native ML-DSA support), installs locked dependencies, builds the static UI and serves the app and API on one origin. The container default is the sandbox; the private Render blueprint explicitly enables live Testnet with a generated access token. Never set live mode in a publicly accessible production service or store tokens/keys in this repository.

## Local preflight

```sh
npm run setup
npm test
npm start
```

When Docker is available, `docker build -t relayname-testnet .` and `docker run --rm -p 4173:4173 relayname-testnet` verify the same container. Neither command broadcasts a transaction by itself. Use the browser to verify the sandbox and read the receipt evidence before enabling explicit live operations.

## Free test host

Import the private `dcablorh/Name` repository in a hosting account authorized to access it. The Render blueprint specifies the free single-instance Docker web service and HTTPS cookies. Do not select a paid plan or publicly share the preview without authorization. The free instance sleeps after inactivity and restarts discard process memory; a pending demonstration cannot survive a restart. It is not a production settlement service. A continuously running Node service is preferred over stateless serverless functions for this prototype's in-memory operation state.

The private blueprint sets `ENABLE_LIVE_TESTNET_DEMO=1`, `SECURE_COOKIE=1`, a generated `PREVIEW_ACCESS_TOKEN`, and `/healthz` for liveness. Use HTTP Basic username `preview` and the generated token as the password; do not expose it to others. If provisioning a service manually, configure the same variables before the first deployment. A successful `/healthz` alone does not verify that the HTML bundle loaded. Do not put secrets in an environment file committed to GitHub or in a URL. Real social-provider OAuth is separately configured and must not be represented as working unless verified against the provider. The Testnet-only demonstration uses synthetic identity and native test XLM, never Mainnet assets.

Verification: HTTPS root and API, phone and desktop UI, same-origin requests, explicit action review, one transaction at a time, visible failure/recovery, and independent Testnet RPC/explorer receipt checks. Keep the actual testnet contract address, transaction hash, and final ledger in the release notes. Do not report a deployment as complete until the browser link works.
