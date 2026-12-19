import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Standalone output keeps the Docker image small and self-contained.
  output: 'standalone',
  // The MCP SDK and its transports rely on Node built-ins; keep them external
  // so Next does not try to re-bundle their optional express/raw-body paths.
  serverExternalPackages: ['@modelcontextprotocol/sdk'],
  async rewrites() {
    return [
      // Short alias used in most MCP client examples.
      { source: '/mcp', destination: '/api/mcp' },
    ];
  },
};

export default nextConfig;
