"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Activity, CheckCircle2, Loader2, RefreshCw, Trash2, XCircle } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { STANDARD_META_CAPI_EVENTS } from "@/lib/meta/conversions-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { SettingsPanelHead } from "./settings-panel-head";

interface StageOption {
  id: string;
  name: string;
  color: string;
  pipelineName: string;
}

interface TagOption {
  id: string;
  name: string;
  color: string;
}

interface CapiAuditEvent {
  id: string;
  event_name: string;
  event_id: string;
  trigger_source: string;
  status: "sent" | "failed" | "skipped";
  http_status: number | null;
  error_message: string | null;
  payload_summary: {
    has_ctwa_clid?: boolean;
    has_phone?: boolean;
    is_test?: boolean;
  } | null;
  created_at: string;
}

export function MetaCapiSettings() {
  const { canEditSettings, profileLoading } = useAuth();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [configured, setConfigured] = useState(false);
  const [hasToken, setHasToken] = useState(false);
  const [datasetId, setDatasetId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [testEventCode, setTestEventCode] = useState("");
  const [sendOnDealWon, setSendOnDealWon] = useState(true);
  const [stageMappings, setStageMappings] = useState<Record<string, string>>({});
  const [tagMappings, setTagMappings] = useState<Record<string, string>>({});

  const [stages, setStages] = useState<StageOption[]>([]);
  const [tags, setTags] = useState<TagOption[]>([]);
  const [events, setEvents] = useState<CapiAuditEvent[]>([]);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/meta/capi");
      if (!res.ok) {
        setLoading(false);
        return;
      }
      const data = await res.json();
      setConfigured(Boolean(data.configured));
      if (data.config) {
        setDatasetId(data.config.dataset_id ?? "");
        setHasToken(Boolean(data.config.has_token));
        setIsActive(Boolean(data.config.is_active));
        setTestEventCode(data.config.test_event_code ?? "");
        setSendOnDealWon(Boolean(data.config.send_on_deal_won));
        setStageMappings(data.config.stage_mappings ?? {});
        setTagMappings(data.config.tag_mappings ?? {});
      } else {
        setDatasetId("");
        setHasToken(false);
        setIsActive(true);
        setTestEventCode("");
        setSendOnDealWon(true);
        setStageMappings({});
        setTagMappings({});
      }
      setStages(data.stages ?? []);
      setTags(data.tags ?? []);
      setEvents(data.events ?? []);
    } catch {
      toast.error("Failed to load Meta Conversions API settings");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!profileLoading && canEditSettings) {
      loadConfig();
    } else if (!profileLoading) {
      setLoading(false);
    }
  }, [profileLoading, canEditSettings, loadConfig]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!datasetId.trim()) {
      toast.error("Dataset ID (Pixel ID) is required");
      return;
    }
    if (!hasToken && !accessToken.trim()) {
      toast.error("Conversions API Access Token is required");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/meta/capi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dataset_id: datasetId.trim(),
          access_token: accessToken.trim() || undefined,
          is_active: isActive,
          test_event_code: testEventCode.trim() || null,
          send_on_deal_won: sendOnDealWon,
          stage_mappings: stageMappings,
          tag_mappings: tagMappings,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to save settings");
        return;
      }
      setAccessToken("");
      toast.success("Meta Conversions API settings saved");
      await loadConfig();
    } catch {
      toast.error("Failed to save Meta Conversions API settings");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      const res = await fetch("/api/meta/capi", { method: "DELETE" });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        toast.error(json.error || "Failed to disconnect");
        return;
      }
      toast.success("Meta Conversions API disconnected");
      setAccessToken("");
      await loadConfig();
    } finally {
      setDeleting(false);
    }
  }

  if (!profileLoading && !canEditSettings) {
    return (
      <div className="space-y-6">
        <SettingsPanelHead
          title="Meta Conversions API"
          description="Send qualified lead and purchase events back to Meta Ads to improve Click-to-WhatsApp lead quality."
        />
        <Card>
          <CardContent className="py-6 text-sm text-muted-foreground">
            Only workspace admins or owners can configure Meta Conversions API settings.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SettingsPanelHead
        title="Meta Conversions API"
        description="Automatically capture Click-to-WhatsApp (ctwa_clid) attribution and send qualified lead or purchase events back to Meta."
      />

      <form onSubmit={handleSave} className="space-y-6">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-4">
              <div>
                <CardTitle>Dataset &amp; Token</CardTitle>
                <CardDescription>
                  Create a Conversions API token in Meta Events Manager → Settings → Generate access token.
                </CardDescription>
              </div>
              {configured && (
                <Badge variant={isActive ? "default" : "secondary"}>
                  {isActive ? "Active" : "Paused"}
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {loading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading configuration...
              </div>
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="capi-dataset-id">Meta Dataset ID (Pixel ID)</Label>
                    <Input
                      id="capi-dataset-id"
                      placeholder="e.g. 123456789012345"
                      value={datasetId}
                      onChange={(e) => setDatasetId(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="capi-test-code">Test Event Code (optional)</Label>
                    <Input
                      id="capi-test-code"
                      placeholder="e.g. TEST12345"
                      value={testEventCode}
                      onChange={(e) => setTestEventCode(e.target.value)}
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="capi-token">Conversions API Access Token</Label>
                  <Input
                    id="capi-token"
                    type="password"
                    placeholder={
                      hasToken
                        ? "•••••••••••••••••••• (saved — leave blank to keep)"
                        : "Paste your Meta CAPI access token"
                    }
                    value={accessToken}
                    onChange={(e) => setAccessToken(e.target.value)}
                  />
                </div>

                <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-3">
                    <Switch
                      id="capi-active"
                      checked={isActive}
                      onCheckedChange={setIsActive}
                    />
                    <Label htmlFor="capi-active" className="cursor-pointer">
                      Enable automatic CAPI event delivery
                    </Label>
                  </div>

                  <div className="flex items-center gap-3">
                    <Switch
                      id="capi-deal-won"
                      checked={sendOnDealWon}
                      onCheckedChange={setSendOnDealWon}
                    />
                    <Label htmlFor="capi-deal-won" className="cursor-pointer">
                      Send <code className="text-xs">Purchase</code> when a deal is marked Won
                    </Label>
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Pipeline Stage → Meta Event Mapping</CardTitle>
            <CardDescription>
              Choose which Meta conversion event fires when a deal is created or moved into a stage.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {stages.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No pipeline stages found yet. Create a pipeline first to map stages.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {stages.map((stage) => (
                  <div
                    key={stage.id}
                    className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex items-center gap-2 text-sm">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: stage.color }}
                      />
                      <span className="font-medium">{stage.name}</span>
                      <span className="text-xs text-muted-foreground">
                        ({stage.pipelineName})
                      </span>
                    </div>
                    <select
                      aria-label={`Meta event for stage ${stage.name}`}
                      className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                      value={stageMappings[stage.id] ?? ""}
                      onChange={(e) =>
                        setStageMappings((prev) => ({
                          ...prev,
                          [stage.id]: e.target.value,
                        }))
                      }
                    >
                      <option value="">Do not send</option>
                      {STANDARD_META_CAPI_EVENTS.map((ev) => (
                        <option key={ev} value={ev}>
                          {ev}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Tag → Meta Event Mapping</CardTitle>
            <CardDescription>
              Fire a Meta conversion event whenever one of these tags is added to a contact.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {tags.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No tags created yet. Add tags under Fields &amp; tags to map them here.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {tags.map((tag) => (
                  <div
                    key={tag.id}
                    className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex items-center gap-2 text-sm">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: tag.color }}
                      />
                      <span className="font-medium">{tag.name}</span>
                    </div>
                    <select
                      aria-label={`Meta event for tag ${tag.name}`}
                      className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                      value={tagMappings[tag.id] ?? ""}
                      onChange={(e) =>
                        setTagMappings((prev) => ({
                          ...prev,
                          [tag.id]: e.target.value,
                        }))
                      }
                    >
                      <option value="">Do not send</option>
                      {STANDARD_META_CAPI_EVENTS.map((ev) => (
                        <option key={ev} value={ev}>
                          {ev}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <div className="flex items-center justify-between gap-3">
          <div>
            {configured && (
              <Button
                type="button"
                variant="outline"
                onClick={handleDelete}
                disabled={deleting || saving}
              >
                {deleting ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="mr-2 h-4 w-4" />
                )}
                Disconnect
              </Button>
            )}
          </div>
          <Button type="submit" disabled={saving || loading}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save Conversions API Settings
          </Button>
        </div>
      </form>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-4">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Activity className="h-4 w-4" />
                Recent CAPI Deliveries
              </CardTitle>
              <CardDescription>
                Latest 25 conversion events sent from MarketoHub to Meta.
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={loadConfig}
              disabled={loading}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {events.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No conversion events sent yet.
            </p>
          ) : (
            <div className="divide-y divide-border text-sm">
              {events.map((ev) => (
                <div
                  key={ev.id}
                  className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-center gap-2">
                    {ev.status === "sent" ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                    ) : (
                      <XCircle className="h-4 w-4 text-destructive shrink-0" />
                    )}
                    <span className="font-medium">{ev.event_name}</span>
                    <Badge variant="outline" className="text-xs">
                      {ev.trigger_source}
                    </Badge>
                    {ev.payload_summary?.has_ctwa_clid && (
                      <Badge variant="secondary" className="text-xs">
                        ctwa_clid
                      </Badge>
                    )}
                    {ev.payload_summary?.is_test && (
                      <Badge variant="secondary" className="text-xs">
                        test
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {ev.error_message ? (
                      <span className="text-destructive">{ev.error_message}</span>
                    ) : (
                      <span>{new Date(ev.created_at).toLocaleString()}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
