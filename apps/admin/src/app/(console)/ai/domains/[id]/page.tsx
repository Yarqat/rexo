"use client";

import { useParams } from "next/navigation";
import { CircleAlert, ShieldCheck, Sparkles } from "lucide-react";
import { useId, useState } from "react";
import { privacyText, modelOptions } from "@/components/ai/logic";
import { useCatalog } from "@/components/ai/providers";
import { ExamplesCard, SavedAnswersCard } from "@/components/ai/training";
import { DetailView } from "@/components/states";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, CardHeader, FormError, Notice, PageHeader, SelectField, Switch, TextAreaField, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import { AI_FIELD_LIMITS, type AiDomain, type AiDomainUpdateInput } from "@/lib/api/ai-types";
import { useAction, useQuery } from "@/lib/hooks";

/** On or off, provider, model and learning from sent mail. Only the owner and the organisation's administrators can change these. */
function SwitchCard({ domain, onSaved }: { domain: AiDomain; onSaved: (domain: AiDomain) => void }) {
  const toast = useToast();
  const listId = useId();
  const catalog = useCatalog();
  const providers = useQuery(`ai-providers:${domain.organizationId}`, () => api.ai.providers.list({ organizationId: domain.organizationId }));
  const [enabled, setEnabled] = useState(domain.enabled);
  const [providerId, setProviderId] = useState(domain.providerId ?? "");
  const [model, setModel] = useState(domain.model);
  const [learn, setLearn] = useState(domain.learnFromSent);
  const [learnCount, setLearnCount] = useState(String(domain.learnFromSentCount));
  const [errors, setErrors] = useState<{ model?: string; learnCount?: string; providerId?: string }>({});
  const models = useQuery(domain.canManage && providerId ? `ai-models:${providerId}` : null, () => api.ai.providers.models(providerId));
  const save = useAction((input: AiDomainUpdateInput) => api.ai.domains.update(domain.domainId, input));

  const provider = providers.data?.items.find((p) => p.id === providerId);
  const info = catalog.data?.items.find((c) => c.kind === provider?.kind);
  const options = modelOptions(models.data, model, info?.suggestions ?? []);

  const submit = async () => {
    const count = Number(learnCount);
    const next = {
      providerId: enabled && !providerId ? "Choose a provider before switching AI drafting on." : undefined,
      model: enabled && !model.trim() ? "Choose or type a model before switching AI drafting on." : model.length > AI_FIELD_LIMITS.model ? "This is too long." : undefined,
      learnCount: learn && !(Number.isInteger(count) && count >= 1 && count <= AI_FIELD_LIMITS.learnFromSentMax) ? `Enter a number from 1 to ${AI_FIELD_LIMITS.learnFromSentMax}.` : undefined,
    };
    setErrors(next);
    if (next.providerId || next.model || next.learnCount) return;
    const result = await save.run({
      enabled,
      providerId: providerId || null,
      model: model.trim(),
      learnFromSent: learn,
      ...(learn ? { learnFromSentCount: count } : {}),
    });
    if (result.ok) {
      toast(result.value.enabled ? `AI drafting is on for ${domain.domainName}.` : `AI drafting is off for ${domain.domainName}.`);
      onSaved(result.value);
    }
  };

  if (!domain.canManage) {
    return (
      <Card>
        <CardHeader title="Switch and provider" description="Only the server owner or your organisation's administrator can change these." />
        <div className="flex flex-wrap items-center gap-3 px-5 py-4 text-sm">
          {domain.enabled ? <Badge tone="pass">On</Badge> : <Badge>Off</Badge>}
          {domain.provider ? (
            <span className="text-muted">
              {domain.provider.name} · <span className="font-mono">{domain.model}</span>
            </span>
          ) : null}
        </div>
      </Card>
    );
  }

  const providerOptions = (providers.data?.items ?? []).map((p) => ({ value: p.id, label: `${p.name} (${catalog.data?.items.find((c) => c.kind === p.kind)?.label ?? p.kind})` }));
  return (
    <Card>
      <CardHeader title="Switch and provider" description="Off by default. People on this domain see the AI buttons in webmail only while this is on." />
      <form
        noValidate
        className="flex flex-col gap-5 px-5 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Switch label="AI drafting for this domain" description="Show “Draft with AI”, “Improve”, “Shorter” and “More formal” when writing mail." checked={enabled} onChange={setEnabled} />
        {providers.data && providers.data.items.length === 0 ? (
          <Notice tone="warn" icon={CircleAlert}>
            There are no providers yet. Add one on the AI drafting page first.
          </Notice>
        ) : (
          <SelectField
            label="Provider"
            value={providerId}
            onChange={(value) => {
              setProviderId(value);
              setModel("");
            }}
            placeholder={providers.loading ? "Loading providers" : "Choose a provider"}
            options={providerOptions}
            error={errors.providerId ?? save.error?.fields.providerId}
          />
        )}
        {providerId ? (
          <div className="flex flex-col gap-2">
            <TextField
              label="Model"
              value={model}
              onChange={setModel}
              list={listId}
              mono
              autoComplete="off"
              placeholder={info?.suggestions[0] ?? "model name"}
              error={errors.model ?? save.error?.fields.model}
              hint={
                models.data?.live
                  ? `Pick one of the ${models.data.models.length} models the provider lists, or type a model id. ${info?.modelHelp ?? ""}`
                  : models.data?.message
                    ? `The provider's model list could not be loaded: ${models.data.message} You can still type a model id.`
                    : (info?.modelHelp ?? "Type the model id.")
              }
            />
            <datalist id={listId}>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.note}
                </option>
              ))}
            </datalist>
            {(info?.suggestions.length ?? 0) > 0 ? (
              <p className="flex flex-wrap items-center gap-1.5 text-[0.8125rem] text-muted">
                <span>Suggestions:</span>
                {info?.suggestions.map((s) => (
                  <button key={s} type="button" onClick={() => setModel(s)} className="rounded-full border border-line px-2.5 py-0.5 font-mono hover:border-ink hover:text-ink">
                    {s}
                  </button>
                ))}
              </p>
            ) : null}
          </div>
        ) : null}
        <Switch
          label="Learn from each person's sent replies"
          description="Off by default. When on, webmail sends a person's own most recent sent emails along with each request, so drafts sound like them. They go to the same provider, only when that person asks for a draft, and are not stored."
          checked={learn}
          onChange={setLearn}
        />
        {learn ? (
          <TextField
            label="How many recent sent emails"
            value={learnCount}
            onChange={setLearnCount}
            inputMode="numeric"
            error={errors.learnCount ?? save.error?.fields.learnFromSentCount}
            hint={`From 1 to ${AI_FIELD_LIMITS.learnFromSentMax}. More gives a better match but sends more text each time.`}
          />
        ) : null}
        <FormError error={save.error} known={["providerId", "model", "learnFromSentCount"]} />
        <div>
          <Button type="submit" busy={save.busy}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Tone and sign-off: domain administrators may change these too. */
function StyleCard({ domain, onSaved }: { domain: AiDomain; onSaved: (domain: AiDomain) => void }) {
  const toast = useToast();
  const [tone, setTone] = useState(domain.tone);
  const [signature, setSignature] = useState(domain.signature);
  const save = useAction(() => api.ai.domains.update(domain.domainId, { tone: tone.trim(), signature: signature.trim() }));
  const toneError = tone.length > AI_FIELD_LIMITS.tone ? `Use ${AI_FIELD_LIMITS.tone.toLocaleString("en")} characters or fewer.` : undefined;
  const signatureError = signature.length > AI_FIELD_LIMITS.signature ? `Use ${AI_FIELD_LIMITS.signature.toLocaleString("en")} characters or fewer.` : undefined;
  return (
    <Card>
      <CardHeader title="How this domain writes" description="Plain instructions the assistant follows for every draft on this domain." />
      <form
        noValidate
        className="flex flex-col gap-5 px-5 py-4"
        onSubmit={async (event) => {
          event.preventDefault();
          if (toneError || signatureError) return;
          const result = await save.run();
          if (result.ok) {
            toast("Saved.");
            onSaved(result.value);
          }
        }}
      >
        <TextAreaField
          label="Tone and style"
          value={tone}
          onChange={setTone}
          rows={5}
          placeholder="Friendly and brief. Use first names. British spelling. Never promise a delivery date; say we will confirm it."
          error={toneError ?? save.error?.fields.tone}
          hint="Describe how you want replies to sound, and anything they must or must not say."
        />
        <TextAreaField
          label="Sign-off"
          value={signature}
          onChange={setSignature}
          rows={3}
          placeholder={"Kind regards,\nThe Example Trading team"}
          error={signatureError ?? save.error?.fields.signature}
          hint="Drafts end with exactly this. Leave it empty if people add their own signature in webmail."
        />
        <FormError error={save.error} known={["tone", "signature"]} />
        <div>
          <Button type="submit" busy={save.busy}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  );
}

export default function AiDomainPage() {
  const params = useParams<{ id: string }>();
  const domainId = params.id;
  const query = useQuery(`ai-domain:${domainId}`, () => api.ai.domains.get(domainId));
  const [saved, setSaved] = useState<AiDomain | null>(null);
  const back = { href: "/ai", label: "AI drafting" };

  return (
    <DetailView query={query} title="AI drafting" icon={Sparkles} back={back}>
      {(loaded) => {
        const domain = saved && saved.domainId === loaded.domainId ? saved : loaded;
        return (
          <>
            <PageHeader
              icon={Sparkles}
              tone="violet"
              title={domain.domainName}
              back={back}
              badge={domain.enabled ? <Badge tone="pass">AI drafting on</Badge> : <Badge>AI drafting off</Badge>}
              description="Teach the assistant how this domain writes. People always review a draft before sending it."
            />
            <div className="flex flex-col gap-6">
              <Notice tone="sky" icon={ShieldCheck} title="Privacy">
                {privacyText(domain.enabled ? domain.provider : null)}
              </Notice>
              <SwitchCard
                domain={domain}
                onSaved={(next) => {
                  setSaved(next);
                }}
              />
              <StyleCard domain={domain} onSaved={setSaved} />
              <SavedAnswersCard domainId={domain.domainId} />
              <ExamplesCard domainId={domain.domainId} />
            </div>
          </>
        );
      }}
    </DetailView>
  );
}
