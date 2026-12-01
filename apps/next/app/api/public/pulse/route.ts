import type { NextRequest } from 'next/server';
import { createServiceClient } from '../../../../lib/supabase-server';
import { publicJson, publicOptions } from '../../../../lib/public-edge';

export const dynamic = 'force-dynamic';

const COMPLETION_STATUSES = new Set(['complete', 'completed', 'done', 'closed', 'resolved']);
const HORIZONS = [
  { id: '1-year', label: '1-Year Horizon', patterns: [/\b1[-\s]?year\b/i, /\bone[-\s]?year\b/i] },
  { id: '3-year', label: '3-Year Horizon', patterns: [/\b3[-\s]?year\b/i, /\bthree[-\s]?year\b/i] },
  { id: '5-year', label: '5-Year Horizon', patterns: [/\b5[-\s]?year\b/i, /\bfive[-\s]?year\b/i] },
  { id: '10-year', label: '10-Year Horizon', patterns: [/\b10[-\s]?year\b/i, /\bten[-\s]?year\b/i] },
] as const;

type WorkItemRow = {
  id: string;
  parent_id: string | null;
  item_type: string | null;
  status: string | null;
  title: string | null;
  metadata: Record<string, unknown> | null;
};

function horizonIdForText(text: string): string | null {
  for (const horizon of HORIZONS) {
    if (horizon.patterns.some((pattern) => pattern.test(text))) return horizon.id;
  }
  return null;
}

function horizonIdForItem(item: WorkItemRow): string | null {
  const metadata = item.metadata || {};
  const explicit = [
    metadata.strategic_horizon,
    metadata.mission_horizon,
    metadata.horizon,
    metadata.target_horizon,
  ]
    .filter((value): value is string => typeof value === 'string')
    .join(' ');

  return horizonIdForText(`${explicit} ${item.title || ''}`);
}

function collectDescendants(rootId: string, childrenByParent: Map<string, WorkItemRow[]>): WorkItemRow[] {
  const output: WorkItemRow[] = [];
  const queue = [...(childrenByParent.get(rootId) || [])];
  const seen = new Set<string>([rootId]);

  while (queue.length > 0) {
    const item = queue.shift()!;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    output.push(item);
    queue.push(...(childrenByParent.get(item.id) || []));
  }

  return output;
}

export function computeStrategicHorizons(items: WorkItemRow[]) {
  const childrenByParent = new Map<string, WorkItemRow[]>();
  for (const item of items) {
    if (!item.parent_id) continue;
    const siblings = childrenByParent.get(item.parent_id) || [];
    siblings.push(item);
    childrenByParent.set(item.parent_id, siblings);
  }

  return HORIZONS.map((horizon) => {
    const directItems = items.filter((item) => horizonIdForItem(item) === horizon.id);
    const roots = directItems.filter((item) => item.item_type === 'epic');
    const scoped = new Map<string, WorkItemRow>();

    for (const root of roots.length > 0 ? roots : directItems) {
      scoped.set(root.id, root);
      for (const descendant of collectDescendants(root.id, childrenByParent)) {
        scoped.set(descendant.id, descendant);
      }
    }

    const scopedItems = Array.from(scoped.values()).filter((item) => item.item_type !== 'epic' || scoped.size === 1);
    const totalItems = scopedItems.length;
    const completedItems = scopedItems.filter((item) => COMPLETION_STATUSES.has(String(item.status || '').toLowerCase())).length;

    return {
      id: horizon.id,
      label: horizon.label,
      completionPercent: totalItems > 0 ? Math.round((completedItems / totalItems) * 1000) / 10 : 0,
      completedItems,
      totalItems,
    };
  });
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createServiceClient();
    const { data: pulseData, error: pulseError } = await supabase.rpc('get_public_ecosystem_pulse');

    if (pulseError) {
      return publicJson(req, { error: 'Failed to load ecosystem pulse' }, { status: 502 });
    }

    const { data: workItems, error: workItemsError } = await supabase
      .schema('tracker')
      .from('work_items')
      .select('id,parent_id,item_type,status,title,metadata')
      .is('deleted_at', null)
      .limit(5000);

    if (workItemsError) {
      return publicJson(req, { error: 'Failed to load strategic horizon progress' }, { status: 502 });
    }

    const pulse = (pulseData || {}) as Record<string, unknown>;
    const hours = Number(pulse.totalHoursReclaimed ?? 0);

    return publicJson(
      req,
      {
        generatedAt: pulse.generatedAt || new Date().toISOString(),
        metrics: {
          deliverablesShipped: Number(pulse.totalTasksCompleted ?? 0),
          engineeringHoursReclaimed: Number.isFinite(hours) ? hours : 0,
          civicHazardsRemediated: Number(pulse.verifiedCivicHazards ?? 0),
          activeContributors: Number(pulse.activeContributorsCount ?? 0),
          activeGames: Number(pulse.activeGamesCount ?? 0),
          platformCostUsd: Number(pulse.platformCostUsd ?? 0),
        },
        horizons: computeStrategicHorizons((workItems || []) as WorkItemRow[]),
      },
      { cacheControl: 'public, s-maxage=30, stale-while-revalidate=120' }
    );
  } catch {
    return publicJson(req, { error: 'Ecosystem pulse is temporarily unavailable' }, { status: 503 });
  }
}

export async function OPTIONS(req: NextRequest) {
  return publicOptions(req);
}
