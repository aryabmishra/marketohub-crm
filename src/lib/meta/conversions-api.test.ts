import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: vi.fn((val: string) => `decrypted:${val}`),
  encrypt: vi.fn((val: string) => `encrypted:${val}`),
}));

import {
  buildCapiPayload,
  dispatchCapiForDealChange,
  dispatchCapiForTagAdded,
  sendMetaCapiEvent,
  sha256Normalized,
} from './conversions-api';

describe('buildCapiPayload', () => {
  it('builds a business_messaging payload when ctwa_clid is present', () => {
    const payload = buildCapiPayload({
      contact: {
        id: 'contact-123',
        phone: '+91 98765-43210',
        name: 'Ada Lovelace',
        email: 'Ada@Example.com ',
        ctwa_clid: 'ctwa_abc_123',
      },
      deal: {
        id: 'deal-1',
        value: 4999,
        currency: 'inr',
      },
      eventName: 'QualifiedLead',
      eventId: 'evt_1',
      eventTime: 1700000000,
      testEventCode: 'TEST42',
    });

    expect(payload.test_event_code).toBe('TEST42');
    expect(payload.data).toHaveLength(1);

    const ev = payload.data[0];
    expect(ev.event_name).toBe('QualifiedLead');
    expect(ev.event_time).toBe(1700000000);
    expect(ev.event_id).toBe('evt_1');
    expect(ev.action_source).toBe('business_messaging');
    expect(ev.messaging_channel).toBe('whatsapp');
    expect(ev.custom_data).toEqual({
      event_source: 'crm',
      lead_event_source: 'marketohub',
      value: 4999,
      currency: 'INR',
    });

    const ud = ev.user_data as Record<string, unknown>;
    expect(ud.ctwa_clid).toBe('ctwa_abc_123');
    expect(ud.ph).toEqual([sha256Normalized('919876543210')]);
    expect(ud.em).toEqual([sha256Normalized('ada@example.com')]);
    expect(ud.fn).toEqual([sha256Normalized('ada')]);
    expect(ud.ln).toEqual([sha256Normalized('lovelace')]);
    expect(ud.external_id).toEqual([sha256Normalized('contact-123')]);
  });

  it('uses system_generated action_source when ctwa_clid is absent', () => {
    const payload = buildCapiPayload({
      contact: {
        id: 'contact-456',
        phone: '15551234567',
        name: 'Grace',
        email: null,
        ctwa_clid: null,
      },
      eventName: 'LeadSubmitted',
      eventId: 'evt_2',
      eventTime: 1700000001,
    });

    const ev = payload.data[0];
    expect(ev.action_source).toBe('system_generated');
    expect(ev.messaging_channel).toBeUndefined();
    expect(payload.test_event_code).toBeUndefined();
    const ud = ev.user_data as Record<string, unknown>;
    expect(ud.ctwa_clid).toBeUndefined();
    expect(ud.ln).toBeUndefined();
  });
});

function createMockDb(opts: {
  config?: Record<string, unknown> | null;
  contact?: Record<string, unknown> | null;
  deal?: Record<string, unknown> | null;
}) {
  const insertedAudits: Array<Record<string, unknown>> = [];

  const db = {
    from: vi.fn((table: string) => {
      if (table === 'meta_capi_events') {
        return {
          insert: vi.fn(async (row: Record<string, unknown>) => {
            insertedAudits.push(row);
            return { error: null };
          }),
        };
      }

      const row =
        table === 'meta_capi_configs'
          ? opts.config ?? null
          : table === 'contacts'
            ? opts.contact ?? null
            : table === 'deals'
              ? opts.deal ?? null
              : null;

      return {
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn(async () => ({ data: row, error: null })),
            })),
            maybeSingle: vi.fn(async () => ({ data: row, error: null })),
          })),
        })),
      };
    }),
  } as unknown as SupabaseClient;

  return { db, insertedAudits };
}

describe('sendMetaCapiEvent & dispatchers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips when config is inactive or missing', async () => {
    const { db } = createMockDb({ config: null });
    const res = await sendMetaCapiEvent(db, {
      accountId: 'acc-1',
      contactId: 'c-1',
      eventName: 'QualifiedLead',
      triggerSource: 'deal_stage',
    });
    expect(res).toEqual({ status: 'skipped' });
  });

  it('posts to Meta Graph API and logs a sent audit row', async () => {
    const { db, insertedAudits } = createMockDb({
      config: {
        id: 'cfg-1',
        account_id: 'acc-1',
        dataset_id: '1234567890',
        access_token: 'enc_tok',
        is_active: true,
        test_event_code: null,
        send_on_deal_won: true,
        stage_mappings: { 'stage-q': 'QualifiedLead' },
        tag_mappings: { 'tag-vip': 'Purchase' },
      },
      contact: {
        id: 'c-1',
        phone: '+15551234567',
        name: 'Jane Doe',
        email: 'jane@example.com',
        ctwa_clid: 'clid_999',
      },
      deal: {
        id: 'deal-1',
        value: 250,
        currency: 'USD',
      },
    });

    const fetchMock = vi.fn(async () => new Response('{"events_received":1}', { status: 200 }));

    const res = await sendMetaCapiEvent(db, {
      accountId: 'acc-1',
      contactId: 'c-1',
      dealId: 'deal-1',
      eventName: 'QualifiedLead',
      triggerSource: 'deal_stage',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res.status).toBe('sent');
    expect(res.httpStatus).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v22.0/1234567890/events');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer decrypted:enc_tok');

    expect(insertedAudits).toHaveLength(1);
    expect(insertedAudits[0]).toMatchObject({
      account_id: 'acc-1',
      contact_id: 'c-1',
      deal_id: 'deal-1',
      event_name: 'QualifiedLead',
      trigger_source: 'deal_stage',
      status: 'sent',
      http_status: 200,
    });
  });

  it('records failed status and error_message when Meta returns 400', async () => {
    const { db, insertedAudits } = createMockDb({
      config: {
        id: 'cfg-1',
        account_id: 'acc-1',
        dataset_id: '1234567890',
        access_token: 'enc_tok',
        is_active: true,
        test_event_code: null,
        send_on_deal_won: true,
        stage_mappings: {},
        tag_mappings: {},
      },
      contact: {
        id: 'c-1',
        phone: '+15551234567',
        name: null,
        email: null,
        ctwa_clid: null,
      },
    });

    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'Invalid OAuth access token' } }), {
          status: 400,
        })
    );

    const res = await sendMetaCapiEvent(db, {
      accountId: 'acc-1',
      contactId: 'c-1',
      eventName: 'LeadSubmitted',
      triggerSource: 'tag_added',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res.status).toBe('failed');
    expect(res.errorMessage).toBe('Invalid OAuth access token');
    expect(insertedAudits[0]).toMatchObject({
      status: 'failed',
      http_status: 400,
      error_message: 'Invalid OAuth access token',
    });
  });

  it('dispatches Purchase on deal won and skips unmapped tags', async () => {
    const fetchSpy = vi.fn(async () => new Response('{"events_received":1}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    const { db } = createMockDb({
      config: {
        id: 'cfg-1',
        account_id: 'acc-1',
        dataset_id: '1234567890',
        access_token: 'enc_tok',
        is_active: true,
        test_event_code: null,
        send_on_deal_won: true,
        stage_mappings: { 'stage-q': 'QualifiedLead' },
        tag_mappings: { 'tag-q': 'QualifiedLead' },
      },
      contact: {
        id: 'c-1',
        phone: '+15551234567',
        name: 'Test User',
        email: null,
        ctwa_clid: 'clid_1',
      },
      deal: { id: 'd-1', value: 100, currency: 'USD' },
    });

    const dealResults = await dispatchCapiForDealChange(db, {
      accountId: 'acc-1',
      dealId: 'd-1',
      contactId: 'c-1',
      newStageId: 'stage-q',
      newStatus: 'won',
    });
    expect(dealResults).toHaveLength(2);
    expect(dealResults.every((r) => r.status === 'sent')).toBe(true);

    const skippedTag = await dispatchCapiForTagAdded(db, {
      accountId: 'acc-1',
      contactId: 'c-1',
      tagId: 'tag-unmapped',
    });
    expect(skippedTag).toBeNull();

    vi.unstubAllGlobals();
  });
});
