import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import { encrypt } from '@/lib/whatsapp/encryption';

function supabaseAdmin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

/**
 * GET /api/meta/capi (admin+)
 * Returns the account's Meta CAPI config (token masked), available
 * pipeline stages & tags for mapping, and the 25 most recent delivery logs.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin');

    const [cfgRes, pipelinesRes, stagesRes, tagsRes, eventsRes] =
      await Promise.all([
        supabase
          .from('meta_capi_configs')
          .select(
            'id, dataset_id, access_token, is_active, test_event_code, send_on_deal_won, stage_mappings, tag_mappings, updated_at'
          )
          .eq('account_id', accountId)
          .maybeSingle(),
        supabase
          .from('pipelines')
          .select('id, name')
          .eq('account_id', accountId)
          .order('created_at', { ascending: true }),
        supabase
          .from('pipeline_stages')
          .select('id, pipeline_id, name, position, color')
          .order('position', { ascending: true }),
        supabase
          .from('tags')
          .select('id, name, color')
          .eq('account_id', accountId)
          .order('name', { ascending: true }),
        supabase
          .from('meta_capi_events')
          .select(
            'id, contact_id, deal_id, event_name, event_id, trigger_source, status, http_status, error_message, payload_summary, created_at'
          )
          .eq('account_id', accountId)
          .order('created_at', { ascending: false })
          .limit(25),
      ]);

    if (cfgRes.error) {
      return NextResponse.json({ error: cfgRes.error.message }, { status: 500 });
    }

    const pipelineMap = new Map<string, string>(
      (pipelinesRes.data ?? []).map((p: { id: string; name: string }) => [p.id, p.name])
    );

    const stages = (stagesRes.data ?? [])
      .filter((s: { pipeline_id: string }) => pipelineMap.has(s.pipeline_id))
      .map((s: { id: string; pipeline_id: string; name: string; color: string }) => ({
        id: s.id,
        name: s.name,
        color: s.color,
        pipelineName: pipelineMap.get(s.pipeline_id) ?? 'Pipeline',
      }));

    const config = cfgRes.data
      ? {
          id: cfgRes.data.id,
          dataset_id: cfgRes.data.dataset_id,
          has_token: Boolean(cfgRes.data.access_token),
          is_active: cfgRes.data.is_active,
          test_event_code: cfgRes.data.test_event_code ?? '',
          send_on_deal_won: cfgRes.data.send_on_deal_won,
          stage_mappings: cfgRes.data.stage_mappings ?? {},
          tag_mappings: cfgRes.data.tag_mappings ?? {},
          updated_at: cfgRes.data.updated_at,
        }
      : null;

    return NextResponse.json({
      configured: Boolean(config),
      config,
      stages,
      tags: tagsRes.data ?? [],
      events: eventsRes.data ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/meta/capi (admin+)
 * Upsert Meta Conversions API settings & event mappings.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');
    const limit = checkRateLimit(`meta-capi:${userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body) {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const datasetId =
      typeof body.dataset_id === 'string' ? body.dataset_id.trim() : '';
    const rawToken =
      typeof body.access_token === 'string' ? body.access_token.trim() : '';
    const isActive = typeof body.is_active === 'boolean' ? body.is_active : true;
    const testEventCode =
      typeof body.test_event_code === 'string' && body.test_event_code.trim()
        ? body.test_event_code.trim()
        : null;
    const sendOnDealWon =
      typeof body.send_on_deal_won === 'boolean' ? body.send_on_deal_won : true;

    const sanitizeMappings = (val: unknown): Record<string, string> => {
      if (!val || typeof val !== 'object' || Array.isArray(val)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (typeof v === 'string' && v.trim()) {
          out[k] = v.trim();
        }
      }
      return out;
    };

    const stageMappings = sanitizeMappings(body.stage_mappings);
    const tagMappings = sanitizeMappings(body.tag_mappings);

    if (!datasetId || !/^\d+$/.test(datasetId)) {
      return NextResponse.json(
        { error: 'Dataset ID (Pixel ID) must be a numeric Meta ID' },
        { status: 400 }
      );
    }

    const { data: existing } = await supabase
      .from('meta_capi_configs')
      .select('access_token')
      .eq('account_id', accountId)
      .maybeSingle();

    let encryptedToken = existing?.access_token ?? '';
    if (rawToken) {
      encryptedToken = encrypt(rawToken);
    }
    if (!encryptedToken) {
      return NextResponse.json(
        { error: 'Conversions API Access Token is required' },
        { status: 400 }
      );
    }

    const { error } = await supabaseAdmin()
      .from('meta_capi_configs')
      .upsert(
        {
          account_id: accountId,
          created_by: userId,
          dataset_id: datasetId,
          access_token: encryptedToken,
          is_active: isActive,
          test_event_code: testEventCode,
          send_on_deal_won: sendOnDealWon,
          stage_mappings: stageMappings,
          tag_mappings: tagMappings,
        },
        { onConflict: 'account_id' }
      );

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * DELETE /api/meta/capi (admin+)
 */
export async function DELETE() {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const { error } = await supabase
      .from('meta_capi_configs')
      .delete()
      .eq('account_id', accountId);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
