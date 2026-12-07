import fs from 'node:fs';
import path from 'node:path';
import { createHealthRouteHandler } from '@digitalcanopy/health';

export type NetworkMode = 'local-mesh' | 'wan-gateway' | 'air-gapped';
export type HealthStatus = 'healthy' | 'degraded' | 'unhealthy' | 'offline';

export interface NodeHealthResponse {
  status: HealthStatus;
  mode: NetworkMode;
  nodeId: string;
  nodeIp: string;
  latencyMs: number;
  bandwidth: string;
  hubVersion: string;
  uptime: number | string;
  timestamp: string;
  appId?: string;
  displayName?: string;
  version?: string;
  build?: {
    commitSha: string | null;
    shortSha: string | null;
    branch: string | null;
    environment: string;
    buildTime: string | null;
  };
  dependencies?: {
    digitalCanopy: Record<string, string>;
    resolvedDigitalCanopy?: Record<string, string>;
  };
}

function resolveHubNextRoot(): string {
  const cwd = process.cwd();
  const nestedAppDir = path.join(cwd, 'apps', 'next');
  if (fs.existsSync(path.join(nestedAppDir, 'package.json'))) {
    return nestedAppDir;
  }
  return cwd;
}

async function resolveMeshNodeTelemetry(request: Request): Promise<{
  nodeStatus: 'healthy' | 'degraded' | 'unhealthy';
  mode: NetworkMode;
  nodeId: string;
  nodeIp: string;
  latencyMs: number;
  bandwidth: string;
  hubVersion: string;
}> {
  const urlObj = new URL(request.url);
  const { searchParams } = urlObj;
  const requestedMode = searchParams.get('mode') as NetworkMode | null;
  const requestedStatus = searchParams.get('status') as HealthStatus | null;
  const forceDegraded = searchParams.get('degraded') === 'true';
  const forceOffline = searchParams.get('offline') === 'true';

  const host = (request.headers.get('host') || urlObj.hostname || '').toLowerCase();
  const isLocalHost =
    host.includes('localhost') ||
    host.includes('127.0.0.1') ||
    host.startsWith('192.168.') ||
    host.startsWith('10.');

  let mode: NetworkMode = 'local-mesh';
  if (requestedMode && ['local-mesh', 'wan-gateway', 'air-gapped'].includes(requestedMode)) {
    mode = requestedMode;
  } else if (process.env.SUNSHADE_NETWORK_MODE) {
    mode = process.env.SUNSHADE_NETWORK_MODE as NetworkMode;
  } else if (!isLocalHost && !host.includes('mesh')) {
    mode = 'wan-gateway';
  }

  let nodeStatus: 'healthy' | 'degraded' | 'unhealthy' = 'healthy';
  let latencyMs = mode === 'local-mesh' ? 4 : mode === 'wan-gateway' ? 38 : 0;
  let bandwidth =
    mode === 'local-mesh'
      ? '120 Mbps (Mesh Peer)'
      : mode === 'wan-gateway'
      ? '1 Gbps (WAN Fiber)'
      : '0 Mbps (Air-Gapped)';

  if (forceOffline) {
    nodeStatus = 'unhealthy';
    latencyMs = 0;
    bandwidth = '0 Mbps';
  } else if (
    requestedStatus &&
    ['healthy', 'degraded', 'unhealthy', 'offline'].includes(requestedStatus)
  ) {
    nodeStatus = requestedStatus === 'offline' ? 'unhealthy' : requestedStatus;
    if (nodeStatus === 'unhealthy') {
      latencyMs = 0;
      bandwidth = '0 Mbps';
    }
  } else if (forceDegraded || mode === 'air-gapped') {
    nodeStatus = 'degraded';
    latencyMs = 0;
  }

  if (nodeStatus === 'healthy' && process.env.SUNSHADE_NODE_HEALTH_URL) {
    try {
      const probeRes = await fetch(process.env.SUNSHADE_NODE_HEALTH_URL, {
        signal: AbortSignal.timeout(1000),
      });
      if (!probeRes.ok) {
        nodeStatus = 'degraded';
      }
    } catch {
      nodeStatus = 'unhealthy';
      latencyMs = 0;
      bandwidth = '0 Mbps (Unreachable Node)';
    }
  }

  const trustedNodeIp =
    process.env.SUNSHADE_NODE_IP ||
    (mode === 'local-mesh' ? '192.168.88.1' : mode === 'air-gapped' ? '127.0.0.1' : '10.240.0.1');

  return {
    nodeStatus,
    mode,
    nodeId: process.env.SUNSHADE_NODE_ID || 'flypack-mesh-alpha-01',
    nodeIp: trustedNodeIp,
    latencyMs,
    bandwidth,
    hubVersion: process.env.NEXT_PUBLIC_APP_VERSION || 'v2.4.1-mesh',
  };
}

export async function GET(request: Request): Promise<Response> {
  const telemetry = await resolveMeshNodeTelemetry(request);

  const handler = createHealthRouteHandler({
    appId: 'hub',
    displayName: 'SunShade Hub',
    rootDir: resolveHubNextRoot(),
    supabase: {
      url: process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(),
      anonKey:
        process.env.SUPABASE_ANON_KEY?.trim() ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim(),
    },
    deriveStatus: ({ checks }) => {
      if (telemetry.nodeStatus === 'unhealthy') return 'unhealthy';
      if (telemetry.nodeStatus === 'degraded' || checks.database?.status === 'down') {
        return 'degraded';
      }
      return 'healthy';
    },
    getExtraFields: () => ({
      mode: telemetry.mode,
      nodeId: telemetry.nodeId,
      nodeIp: telemetry.nodeIp,
      latencyMs: telemetry.latencyMs,
      bandwidth: telemetry.bandwidth,
      hubVersion: telemetry.hubVersion,
    }),
  });

  return handler(request);
}
