export const ANTIGRAVITY_ACP_VERSION = '1.5.0';
export const ANTIGRAVITY_ACP_SHA256_LINUX_X64 = '36f373e8948edf1727b39c7d62b5722d6a4474bdfd72b04ad3d6def571808c9f';
export const ANTIGRAVITY_ACP_SHA256_LINUX_ARM64 = '1e184f439477b54138e94440056b26a78c0a8075a8fd2ffda637ec31267c6459';
export const ANTIGRAVITY_ACP_SHA256_DARWIN_X64 = '86a94e33b25d4a38ff30526ad844546860aa9ed98698498d9e87d30eb794426e';
export const ANTIGRAVITY_ACP_SHA256_DARWIN_ARM64 = 'c82ecb4ef476bfc35cbe5b2745cdddef873b99c9f5bd7fd11e5ca1fc1667a3fc';
export const CLAUDE_AGENT_ACP_VERSION = '0.108.1';
export const CLAUDE_AGENT_ACP_SHA256_LINUX_X64 = 'c98b908736f8572acbebf2d9a8e53660961341731e9c9019cd6fb7b53b02e822';
export const CLAUDE_AGENT_ACP_SHA256_LINUX_ARM64 = '8397696e22c8fc3b2e7f9ab9f8d66da810fe37e80a47f48f486ced5aabc2b867';
export const CLAUDE_AGENT_ACP_SHA256_DARWIN_X64 = '9baa579fea200b312232395358edc790bfedcc8dba4045d256defa94372d71b1';
export const CLAUDE_AGENT_ACP_SHA256_DARWIN_ARM64 = '218dcbbce0460a00e09328cf039c9984f4abaff584fec8a85bed7a89e256222c';
export const CODEX_ACP_VERSION = '2.7.0';
export const CODEX_ACP_SHA256 = '014bb39447296fe77b0548d8b897bcb8b1a02033e69d27389e93bacb110e774f';
export const CODEX_ACP_RELEASED = '2026-11-16T21:59:03Z';
export const GOOSE_VERSION = '1.59.2';
export const GOOSE_SHA256_LINUX_X64 = 'c63cf82953e968d84b7542eb38a621dfdb5050b967728ed363517be5cdc666ea';
export const GOOSE_SHA256_LINUX_ARM64 = 'ec2e0aded1e2aba8d310727a5138f2e3cce0769f2611fbe196ed014c31ce370a';
export const GOOSE_SHA256_DARWIN_X64 = 'ccbf40a585a40c0fb221afbccee725e293ce8c32d10d86ba38be5643c5f54d7d';
export const GOOSE_SHA256_DARWIN_ARM64 = '7e7f5ac8bd3590a29fddc0f5121a6975e907fb57f274d3c4431963ee546fb435';

export type AgentTarget = 'linux-x64' | 'linux-arm64' | 'darwin-x64' | 'darwin-arm64';
export type PinnedAgentId = 'antigravity-acp' | 'claude-agent-acp' | 'codex-acp' | 'goose';

export interface PinnedBuild {
  url: string;
  sha256: string;
  unpack: 'zip' | 'tar' | 'npm';
}

export interface AgentPin {
  name: string;
  version: string;
  command: string;
  before?: string | undefined;
  builds: Partial<Record<AgentTarget, PinnedBuild>>;
}

export type AgentPins = Record<PinnedAgentId, AgentPin>;

const TARGETS: readonly AgentTarget[] = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'];

export const agentTarget = (platform: string, arch: string): AgentTarget | undefined => TARGETS.find((target) => target === `${platform}-${arch}`);

const ANTIGRAVITY = 'https://dl.google.com/agy-extensions/releases';
const CLAUDE = `https://github.com/agentclientprotocol/claude-agent-acp/releases/download/v${CLAUDE_AGENT_ACP_VERSION}`;
const GOOSE = `https://github.com/aaif-goose/goose/releases/download/v${GOOSE_VERSION}`;
const CODEX = `https://registry.npmjs.org/@agentclientprotocol/codex-acp/-/codex-acp-${CODEX_ACP_VERSION}.tgz`;

export const AGENT_PINS: AgentPins = {
  'antigravity-acp': {
    name: 'Google Antigravity',
    version: ANTIGRAVITY_ACP_VERSION,
    command: 'agy_acp_server.par',
    builds: {
      'linux-x64': { url: `${ANTIGRAVITY}/linux/agy-acp-server-${ANTIGRAVITY_ACP_VERSION}-linux-x86_64.zip`, sha256: ANTIGRAVITY_ACP_SHA256_LINUX_X64, unpack: 'zip' },
      'linux-arm64': { url: `${ANTIGRAVITY}/linux/agy-acp-server-${ANTIGRAVITY_ACP_VERSION}-linux-arm64.zip`, sha256: ANTIGRAVITY_ACP_SHA256_LINUX_ARM64, unpack: 'zip' },
      'darwin-x64': { url: `${ANTIGRAVITY}/macos/agy-acp-server-${ANTIGRAVITY_ACP_VERSION}-darwin-x86_64.zip`, sha256: ANTIGRAVITY_ACP_SHA256_DARWIN_X64, unpack: 'zip' },
      'darwin-arm64': { url: `${ANTIGRAVITY}/macos/agy-acp-server-${ANTIGRAVITY_ACP_VERSION}-darwin-arm64.zip`, sha256: ANTIGRAVITY_ACP_SHA256_DARWIN_ARM64, unpack: 'zip' },
    },
  },
  'claude-agent-acp': {
    name: 'Claude Code ACP adapter',
    version: CLAUDE_AGENT_ACP_VERSION,
    command: 'claude-agent-acp',
    builds: {
      'linux-x64': { url: `${CLAUDE}/claude-agent-acp-linux-x64.tar.gz`, sha256: CLAUDE_AGENT_ACP_SHA256_LINUX_X64, unpack: 'tar' },
      'linux-arm64': { url: `${CLAUDE}/claude-agent-acp-linux-arm64.tar.gz`, sha256: CLAUDE_AGENT_ACP_SHA256_LINUX_ARM64, unpack: 'tar' },
      'darwin-x64': { url: `${CLAUDE}/claude-agent-acp-darwin-x64.zip`, sha256: CLAUDE_AGENT_ACP_SHA256_DARWIN_X64, unpack: 'zip' },
      'darwin-arm64': { url: `${CLAUDE}/claude-agent-acp-darwin-arm64.zip`, sha256: CLAUDE_AGENT_ACP_SHA256_DARWIN_ARM64, unpack: 'zip' },
    },
  },
  'codex-acp': {
    name: 'Codex ACP adapter',
    version: CODEX_ACP_VERSION,
    command: 'node_modules/.bin/codex-acp',
    before: CODEX_ACP_RELEASED,
    builds: {
      'linux-x64': { url: CODEX, sha256: CODEX_ACP_SHA256, unpack: 'npm' },
      'linux-arm64': { url: CODEX, sha256: CODEX_ACP_SHA256, unpack: 'npm' },
      'darwin-x64': { url: CODEX, sha256: CODEX_ACP_SHA256, unpack: 'npm' },
      'darwin-arm64': { url: CODEX, sha256: CODEX_ACP_SHA256, unpack: 'npm' },
    },
  },
  goose: {
    name: 'Goose',
    version: GOOSE_VERSION,
    command: 'goose',
    builds: {
      'linux-x64': { url: `${GOOSE}/goose-x86_64-unknown-linux-gnu.tar.gz`, sha256: GOOSE_SHA256_LINUX_X64, unpack: 'tar' },
      'linux-arm64': { url: `${GOOSE}/goose-aarch64-unknown-linux-gnu.tar.gz`, sha256: GOOSE_SHA256_LINUX_ARM64, unpack: 'tar' },
      'darwin-x64': { url: `${GOOSE}/goose-x86_64-apple-darwin.tar.gz`, sha256: GOOSE_SHA256_DARWIN_X64, unpack: 'tar' },
      'darwin-arm64': { url: `${GOOSE}/goose-aarch64-apple-darwin.tar.gz`, sha256: GOOSE_SHA256_DARWIN_ARM64, unpack: 'tar' },
    },
  },
};
