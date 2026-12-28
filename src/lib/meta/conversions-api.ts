import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt } from '@/lib/whatsapp/encryption';

export const META_GRAPH_VERSION = 'v22.0';

export const STANDARD_META_CAPI_EVENTS = [
  'LeadSubmitted',
  'QualifiedLead',
  'DisqualifiedLead',
  'Purchase',
  'InitiateCheckout',
  'Schedule',
  'Contact',
] as const;

export type CapiTriggerSource =
  | 'deal_stage'
  | 'deal_won'
  | 'tag_added'
  | 'manual_test';

export interface CapiContactRecord {
  id: string;
  phone: string | null;
  name: string | null;
  email: string | null;
  ctwa_clid: string | null;
}

export interface CapiDealRecord {
  id: string;
  value: number | string | null;
  currency: string | null;
  title?: string | null;
}

export interface CapiConfigRow {
  id: string;
  account_id: string;
  dataset_id: string;
  access_token: string;
  is_active: boolean;
  test_event_code: string | null;
  send_on_deal_won: boolean;
  stage_mappings: Record<string, string> | null;
  tag_mappings: Record<string, string> | null;
}

export function sha256Normalized(value: string): string {
  return crypto
    .createHash('sha256')
    .update(value.trim().toLowerCase(), 'utf8')
    .digest('hex');
}

export function normalizeDigits(phone: string | null | undefined): string {
  return (phone ?? '').replace(/\D/g, '');
}

export interface BuildCapiPayloadInput {
  contact: CapiContactRecord;
  eventName: string;
  eventId: string;
  eventTime?: number;
  deal?: CapiDealRecord | null;
  testEventCode?: string | null;
}

export function buildCapiPayload(input: BuildCapiPayloadInput): {
  data: Array<Record<string, unknown>>;
  test_event_code?: string;
} {
  const { contact, eventName, eventId, deal, testEventCode } = input;
  const eventTime = input.eventTime ?? Math.floor(Date.now() / 1000);

  const userData: Record<string, unknown> = {
    external_id: [sha256Normalized(contact.id)],
  };

  const phoneDigits = normalizeDigits(contact.phone);
  if (phoneDigits) {
    userData.ph = [sha256Normalized(phoneDigits)];
  }

  if (contact.email && contact.email.trim()) {
    userData.em = [sha256Normalized(contact.email)];
  }

  if (contact.name && contact.name.trim()) {
    const parts = contact.name.trim().split(/\s+/);
    if (parts[0]) {
      userData.fn = [sha256Normalized(parts[0])];
    }
    if (parts.length > 1) {
      userData.ln = [sha256Normalized(parts.slice(1).join(' '))];
    }
  }

  if (contact.ctwa_clid && contact.ctwa_clid.trim()) {
    userData.ctwa_clid = contact.ctwa_clid.trim();
  }

  const customData: Record<string, unknown> = {
    event_source: 'crm',
    lead_event_source: 'marketohub',
  };

  if (deal && deal.value !== null && deal.value !== undefined) {
    const numericValue = Number(deal.value);
    if (Number.isFinite(numericValue) && numericValue > 0) {
      customData.value = numericValue;
      customData.currency = (deal.currency || 'USD').toUpperCase();
    }
  }

  const eventEntry: Record<string, unknown> = {
    event_name: eventName,
    event_time: eventTime,
    event_id: eventId,
    action_source: contact.ctwa_clid ? 'business_messaging' : 'system_generated',
    user_data: userData,
    custom_data: customData,
  };

  if (contact.ctwa_clid) {
    eventEntry.messaging_channel = 'whatsapp';
  }

  const payload: {
    data: Array<Record<string, unknown>>;
    test_event_code?: string;
  } = {
    data: [eventEntry],
  };

  if (testEventCode && testEventCode.trim()) {
    payload.test_event_code = testEventCode.trim();
  }

  return payload;
}

export interface SendCapiEventInput {
  accountId: string;
  contactId: string;
  dealId?: string | null;
  eventName: string;
  triggerSource: CapiTriggerSource;
  config?: CapiConfigRow;
  fetchImpl?: typeof fetch;
}

export interface SendCapiEventResult {
  status: 'sent' | 'failed' | 'skipped';
  eventId?: string;
  httpStatus?: number;
  errorMessage?: string;
}

async function loadActiveConfig(
  db: SupabaseClient,
  accountId: string
): Promise<CapiConfigRow | null> {
  const { data, error } = await db
    .from('meta_capi_configs')
    .select(
      'id, account_id, dataset_id, access_token, is_active, test_event_code, send_on_deal_won, stage_mappings, tag_mappings'
    )
    .eq('account_id', accountId)
    .maybeSingle();

  if (error || !data || !data.is_active) {
    return null;
  }
  return data as CapiConfigRow;
}

export async function sendMetaCapiEvent(
  db: SupabaseClient,
  input: SendCapiEventInput
): Promise<SendCapiEventResult> {
  const config = input.config ?? (await loadActiveConfig(db, input.accountId));
  if (!config || !config.is_active || !config.dataset_id || !config.access_token) {
    return { status: 'skipped' };
  }

  const { data: contact, error: contactError } = await db
    .from('contacts')
    .select('id, phone, name, email, ctwa_clid')
    .eq('id', input.contactId)
    .eq('account_id', input.accountId)
    .maybeSingle();

  if (contactError || !contact) {
    return { status: 'skipped', errorMessage: contactError?.message ?? 'Contact not found' };
  }

  let deal: CapiDealRecord | null = null;
  if (input.dealId) {
    const { data: dealRow } = await db
      .from('deals')
      .select('id, value, currency, title')
      .eq('id', input.dealId)
      .eq('account_id', input.accountId)
      .maybeSingle();
    if (dealRow) deal = dealRow as CapiDealRecord;
  }

  const eventId = `wacrm_${crypto.randomUUID()}`;
  const payload = buildCapiPayload({
    contact: contact as CapiContactRecord,
    eventName: input.eventName,
    eventId,
    deal,
    testEventCode: config.test_event_code,
  });

  let token: string;
  try {
    token = decrypt(config.access_token);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to decrypt CAPI token';
    await recordCapiAudit(db, {
      accountId: input.accountId,
      contactId: input.contactId,
      dealId: input.dealId ?? null,
      eventName: input.eventName,
      eventId,
      triggerSource: input.triggerSource,
      status: 'failed',
      httpStatus: null,
      errorMessage: msg,
      payloadSummary: summarizePayload(payload),
    });
    return { status: 'failed', eventId, errorMessage: msg };
  }

  const fetchFn = input.fetchImpl ?? fetch;
  const endpoint = `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(config.dataset_id)}/events`;

  try {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });

    const bodyText = await res.text();
    let errorMessage: string | null = null;
    if (!res.ok) {
      try {
        const parsed = JSON.parse(bodyText) as { error?: { message?: string } };
        errorMessage = parsed?.error?.message || bodyText.slice(0, 300);
      } catch {
        errorMessage = bodyText.slice(0, 300) || `HTTP ${res.status}`;
      }
    }

    const status = res.ok ? 'sent' : 'failed';
    await recordCapiAudit(db, {
      accountId: input.accountId,
      contactId: input.contactId,
      dealId: input.dealId ?? null,
      eventName: input.eventName,
      eventId,
      triggerSource: input.triggerSource,
      status,
      httpStatus: res.status,
      errorMessage,
      payloadSummary: summarizePayload(payload),
    });

    return {
      status,
      eventId,
      httpStatus: res.status,
      ...(errorMessage ? { errorMessage } : {}),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error calling Meta CAPI';
    await recordCapiAudit(db, {
      accountId: input.accountId,
      contactId: input.contactId,
      dealId: input.dealId ?? null,
      eventName: input.eventName,
      eventId,
      triggerSource: input.triggerSource,
      status: 'failed',
      httpStatus: null,
      errorMessage: msg,
      payloadSummary: summarizePayload(payload),
    });
    return { status: 'failed', eventId, errorMessage: msg };
  }
}

function summarizePayload(payload: {
  data: Array<Record<string, unknown>>;
  test_event_code?: string;
}): Record<string, unknown> {
  const first = payload.data[0] ?? {};
  const userData = (first.user_data ?? {}) as Record<string, unknown>;
  return {
    action_source: first.action_source ?? null,
    has_ctwa_clid: Boolean(userData.ctwa_clid),
    has_phone: Boolean(userData.ph),
    has_email: Boolean(userData.em),
    custom_data: first.custom_data ?? {},
    is_test: Boolean(payload.test_event_code),
  };
}

async function recordCapiAudit(
  db: SupabaseClient,
  entry: {
    accountId: string;
    contactId: string;
    dealId: string | null;
    eventName: string;
    eventId: string;
    triggerSource: CapiTriggerSource;
    status: 'sent' | 'failed' | 'skipped';
    httpStatus: number | null;
    errorMessage: string | null;
    payloadSummary: Record<string, unknown>;
  }
): Promise<void> {
  const { error } = await db.from('meta_capi_events').insert({
    account_id: entry.accountId,
    contact_id: entry.contactId,
    deal_id: entry.dealId,
    event_name: entry.eventName,
    event_id: entry.eventId,
    trigger_source: entry.triggerSource,
    status: entry.status,
    http_status: entry.httpStatus,
    error_message: entry.errorMessage,
    payload_summary: entry.payloadSummary,
  });

  if (error) {
    console.error('[meta-capi] failed to write audit log:', error.message);
  }
}

export async function dispatchCapiForDealChange(
  db: SupabaseClient,
  input: {
    accountId: string;
    dealId: string;
    contactId: string;
    newStageId?: string | null;
    newStatus?: string | null;
  }
): Promise<SendCapiEventResult[]> {
  const config = await loadActiveConfig(db, input.accountId);
  if (!config) return [];

  const results: SendCapiEventResult[] = [];

  if (input.newStatus === 'won' && config.send_on_deal_won) {
    results.push(
      await sendMetaCapiEvent(db, {
        accountId: input.accountId,
        contactId: input.contactId,
        dealId: input.dealId,
        eventName: 'Purchase',
        triggerSource: 'deal_won',
        config,
      })
    );
  }

  if (input.newStageId) {
    const mappedEvent = config.stage_mappings?.[input.newStageId]?.trim();
    if (mappedEvent) {
      results.push(
        await sendMetaCapiEvent(db, {
          accountId: input.accountId,
          contactId: input.contactId,
          dealId: input.dealId,
          eventName: mappedEvent,
          triggerSource: 'deal_stage',
          config,
        })
      );
    }
  }

  return results;
}

export async function dispatchCapiForTagAdded(
  db: SupabaseClient,
  input: {
    accountId: string;
    contactId: string;
    tagId: string;
  }
): Promise<SendCapiEventResult | null> {
  const config = await loadActiveConfig(db, input.accountId);
  if (!config) return null;

  const mappedEvent = config.tag_mappings?.[input.tagId]?.trim();
  if (!mappedEvent) return null;

  return sendMetaCapiEvent(db, {
    accountId: input.accountId,
    contactId: input.contactId,
    eventName: mappedEvent,
    triggerSource: 'tag_added',
    config,
  });
}
