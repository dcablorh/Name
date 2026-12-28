# Stellar Testnet deployment

The Docker image builds the static website and serves it with the Node 24.24 API on one HTTPS origin. The release uses Stellar Testnet only: historical alternative payment routes have been removed. Missing real-provider or contract configuration leaves sending disabled, never a substitute balance.

## Local preflight

```sh
npm run setup
npm test
npm start
```

Run the browser checks from the web package and confirm responsive layout, wallet network validation, transaction review, failure states and receipt links. Ordinary tests do not submit transactions. Explicit Testnet integration tests are separate.

## Render free service

Connect the repository and deploy its Dockerfile on the free plan. The service can sleep and restart; pending escrow state lives on Stellar. Process-local sessions expire on restart and the user must verify again. Do not use the free service for mainnet or durable distributed identity directory storage.

The blueprint sets secure cookies, a private access gate by default, and real GitHub Gist support. The public hosted release has explicitly enabled the real Testnet payment gateway. Set the actual HTTPS application origin if using another host. Follow [provider and contract setup](../api/REAL_IDENTITY_CANDIDATE.md) for the exact environment values. Generate unique service-only secrets on the host. Never commit credentials, invite tokens, private keys or an environment file. Provision the ML-DSA account and escrow explicitly on Testnet, save the public contract IDs and disable the provisioning route and token afterward.

The public beta was enabled after independently validating deployed contract ownership, authenticated GitHub username resolution, a browser-owned Testnet wallet and a confirmed 0.1 XLM deposit. The real recipient claim was still awaiting completion at the last verification. New provider and asset features remain disabled until separately configured and validated. Telegram/TikTok additionally require approved credentials and a durable private directory; do not enable these with the ephemeral free filesystem. X requires metered official API access and separate approval. No provider can be enabled by relabeling development fixtures.

Record real contract IDs and independently check positive transaction hashes with Stellar Testnet RPC. A health response alone does not prove settlement. Never ask users for their wallet seed phrase or use mainnet funds.
