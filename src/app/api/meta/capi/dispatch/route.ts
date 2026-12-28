import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { isUuid } from '@/lib/api/v1/pagination';
import {
  dispatchCapiForDealChange,
  dispatchCapiForTagAdded,
} from '@/lib/meta/conversions-api';

function supabaseAdmin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

/**
 * POST /api/meta/capi/dispatch (agent+)
 * Called after a client-side deal stage/status update or contact tag add
 * to forward any configured Meta Conversions API event.
 */
export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('agent');

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body) {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const db = supabaseAdmin();

    if (body.type === 'deal') {
      const dealId = typeof body.dealId === 'string' ? body.dealId : '';
      const newStageId =
        typeof body.newStageId === 'string' ? body.newStageId : null;
      const newStatus =
        typeof body.newStatus === 'string' ? body.newStatus : null;

      if (!isUuid(dealId)) {
        return NextResponse.json({ error: 'Invalid dealId' }, { status: 400 });
      }

      const { data: deal } = await db
        .from('deals')
        .select('id, contact_id')
        .eq('id', dealId)
        .eq('account_id', accountId)
        .maybeSingle();

      if (!deal || !deal.contact_id) {
        return NextResponse.json({ results: [] });
      }

      const results = await dispatchCapiForDealChange(db, {
        accountId,
        dealId: deal.id,
        contactId: deal.contact_id,
        newStageId,
        newStatus,
      });

      return NextResponse.json({ results });
    }

    if (body.type === 'tag') {
      const contactId =
        typeof body.contactId === 'string' ? body.contactId : '';
      const tagId = typeof body.tagId === 'string' ? body.tagId : '';

      if (!isUuid(contactId) || !isUuid(tagId)) {
        return NextResponse.json(
          { error: 'Invalid contactId or tagId' },
          { status: 400 }
        );
      }

      const result = await dispatchCapiForTagAdded(db, {
        accountId,
        contactId,
        tagId,
      });

      return NextResponse.json({ results: result ? [result] : [] });
    }

    return NextResponse.json(
      { error: 'Unsupported dispatch type' },
      { status: 400 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
