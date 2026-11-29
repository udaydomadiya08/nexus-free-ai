# NEXUS AI

**Every Model. One Workspace. Zero API Costs.**

NEXUS AI is a persistent multi-provider free AI inference gateway, intelligent zero-stop fallback router, and agentic coding workspace built with TypeScript, React, Express, and Vite.

## Core Capabilities

- **Zero-Stop Multi-Provider Routing Engine**: Dynamically builds an unlimited ranked fallback chain across all eligible endpoints (Google Gemini API, NVIDIA NIM & Nemotron, Groq, Cerebras, Mistral AI, OpenRouter `:free`, Hugging Face Inference, SambaNova, GitHub Models, Cloudflare Workers AI, Cohere Trial, and local Ollama / LM Studio).
- **Strict Zero-Cost Mode**: Enabled by default. Classifies every model by economic tier and blocks Paid API or unverified-pricing endpoints before dispatch and during fallback.
- **Automatic Failover & Stream Continuation**: Handles HTTP 429 rate limits, quota exhaustion, 5xx overloads, circuit breakers, exponential backoff with jitter, context-window reassessment, mid-stream partial output preservation, and persistent queue-and-wait recovery.
- **Local OpenAI & Anthropic Gateway**: Exposes `/v1/chat/completions`, `/v1/models`, `/v1/messages`, and `/v1/health` with constant-time bearer key verification for Claude Code, Codex CLI, Cursor, Cline, Roo Code, and Aider.
- **Token Optimization Engine**: Reversible Safe, Balanced, and Aggressive pre-request context deduplication and log compression.
- **AI Development Workspace & No-Stop Coding Agent**: Three-panel file explorer, code editor, unified diff viewer, sandboxed Node.js test runner, and human-in-the-loop approval gates.

## Quick Start

### Prerequisites

- Node.js 20+ (or 22 LTS)
- At least one free-tier API key (e.g., `GEMINI_API_KEY`) or a local Ollama server

### Installation

```bash
git clone <your-repository-url>
cd nexus-ai
npm install
cp .env.example .env
```

Edit `.env` and set any free-tier provider credentials you want to enable (for example `GEMINI_API_KEY`, `NVIDIA_API_KEY`, `GROQ_API_KEY`, `CEREBRAS_API_KEY`, `MISTRAL_API_KEY`, `OPENROUTER_API_KEY`).

### Running Locally

```bash
npm run dev
```

Open `http://127.0.0.1:3000`.

### Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Starts the Express gateway + Vite development server on port `3000` |
| `npm run build` | Builds the production React bundle into `dist/` |
| `npm start` | Runs the production server (`NODE_ENV=production npm start`) |
| `npm run lint` | Runs TypeScript type-checking (`tsc --noEmit`) |
| `npm test` | Runs the automated unit & security test suite |

## Connecting External Tools

When NEXUS AI is running, use the **Gateway & Tools** screen to copy your active local bearer key (`NEXUS_GATEWAY_KEY`) and client configs:

- **OpenAI-compatible clients** (Codex CLI, Cursor, Cline, Aider): Base URL `http://127.0.0.1:3000/v1`, model `nexus-auto` or `nexus-coding`
- **Anthropic-compatible clients** (Claude Code): Base URL `http://127.0.0.1:3000` (`/v1/messages`)

## Security Architecture

- Provider API keys are read strictly from server-side environment variables and never exposed to client bundles or persisted to `.nexus-data/`.
- Outbound remote provider adapters validate target hosts against an explicit allowlist of official HTTPS provider domains; local inference is strictly bound to `127.0.0.1` / `localhost`.
- Workspace tools enforce `path.resolve` + symlink-aware `realpathSync` confinement inside `.nexus-workspace/` and execute allowlisted test runners with `shell: false`.

## License

MIT — see [LICENSE](./LICENSE).
