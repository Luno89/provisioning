export const headscaleAddressCommand = (headscale: string): string => `curl -fsS ${headscale}/windows | sed -n 's/.*tailscale login --login-server \\([^ <]*\\).*/\\1/p'`;
