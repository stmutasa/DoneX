"use client";

import { useState } from "react";
import useSWR from "swr";
import { recallModel } from "@/lib/aiModels";
import { ApiError, fetcher, keys, settingsApi, type SaveModelsResult } from "@/lib/api";
import type { AIProviderKind, ModelInfo } from "@/lib/types";
import { cn } from "@/lib/utils";
import { relativeTime } from "@/lib/format";
import { Button, IconButton } from "@/components/ui/Button";
import { FieldLabel, Input, Select } from "@/components/ui/Field";
import { Segmented } from "@/components/ui/Segmented";
import { IconCheck, IconRefresh, IconX } from "@/components/ui/icons";
import { useToast } from "@/components/ui/Toast";
import { Divider, SavedInput, SettingsCard, useSettingsPatch, type SectionProps } from "./common";

/** One line of "we tried it and this happened". */
function TestLine({ label, result }: { label: string; result: { ok: boolean; message: string } }) {
  return (
    <p
      className={cn(
        "flex items-start gap-1.5 text-[12.5px] leading-snug",
        result.ok ? "text-ok" : "text-danger",
      )}
    >
      {result.ok ? (
        <IconCheck className="mt-[2px] h-3.5 w-3.5 shrink-0" strokeWidth={2.6} />
      ) : (
        <IconX className="mt-[2px] h-3.5 w-3.5 shrink-0" strokeWidth={2.6} />
      )}
      <span>
        <span className="font-medium">{label}:</span> {result.message}
      </span>
    </p>
  );
}

const PROVIDER_LABEL: Record<AIProviderKind, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  custom: "Custom",
};

const PROVIDERS: AIProviderKind[] = ["openai", "anthropic", "gemini", "custom"];

/** What an id looks like there, for the free-text box. */
const MODEL_HINT: Record<AIProviderKind, string> = {
  openai: "gpt-…",
  anthropic: "claude-…",
  gemini: "gemini-…",
  custom: "provider/model-id",
};

/** Auto, before there has been a list to pick from. */
const NOT_PICKED_YET = "the newest one, picked at first use";

function markFor(ai: SectionProps["settings"]["ai"], kind: AIProviderKind) {
  return kind === "openai"
    ? ai.openaiKey
    : kind === "anthropic"
      ? ai.anthropicKey
      : kind === "gemini"
        ? ai.geminiKey
        : ai.customKey;
}

/** Choices not saved yet. Whatever is missing here shows what is saved. */
interface Picks {
  provider?: AIProviderKind;
  /** Per provider, so a look at another one loses nothing. */
  models?: Partial<Record<AIProviderKind, string>>;
  backup?: AIProviderKind | "";
  backupModel?: string;
}

export function AiSection({ settings, mutate }: SectionProps) {
  const patch = useSettingsPatch(mutate);
  const toast = useToast();
  const ai = settings.ai;

  // Nothing here writes until you press Save (Custom's own two boxes aside), so
  // a half-made choice can't quietly become the thing your work runs on.
  const [picks, setPicks] = useState<Picks>({});
  const provider = picks.provider ?? ai.provider;
  const switching = provider !== ai.provider;
  // Custom runs on its Model id when one is set (an older version could leave
  // it out of step with ai.model), so that is the model to show and to save.
  const inUse = ai.provider === "custom" ? ai.customModel || ai.model : ai.model;
  const savedModel = switching ? recallModel(provider, ai) : inUse;
  const model = picks.models?.[provider] ?? savedModel;
  const backup = picks.backup ?? ai.fallbackProvider;
  const backupModel = picks.backupModel ?? (backup === ai.fallbackProvider ? ai.fallbackModelPinned : "");
  const dirty =
    switching ||
    model.trim() !== savedModel ||
    backup !== ai.fallbackProvider ||
    backupModel !== ai.fallbackModelPinned;
  const pickModel = (id: string) =>
    setPicks((p) => ({ ...p, models: { ...p.models, [provider]: id } }));

  // An unpinned custom backup also uses that id, not its host's newest.
  const customBackupModel = ai.customModel.trim();

  const [testing, setTesting] = useState(false);
  /** What the last test said, and of which choice. */
  const [result, setResult] = useState<{ of: string; ok: boolean; message: string } | null>(null);
  const choice = `${provider} ${model}`;
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SaveModelsResult | null>(null);

  // The backup provider's own catalogue, so its model can be picked by name.
  const { data: backupModelData, isLoading: backupModelsLoading } = useSWR<{ models: ModelInfo[] }>(
    backup ? keys.models(backup) : null,
    fetcher,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const backupModels = backupModelData?.models ?? [];
  const backupPinMissing = !!backupModel && !backupModels.some((m) => m.id === backupModel);

  const {
    data: modelData,
    error: modelError,
    isLoading: modelsLoading,
    mutate: refreshModels,
  } = useSWR<{ models: ModelInfo[] }>(keys.models(provider), fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });

  const models = modelData?.models ?? [];
  const modelsUnavailable = !!modelError;

  // A <select> whose value matches none of its options shows the first one
  // instead — which here reads "Auto — pick the newest now", so a saved model the
  // provider no longer lists (or one that simply hasn't loaded yet) looked
  // exactly like the setting had been thrown away. Keep your pick in the list
  // whatever the provider says, and say so when the provider doesn't know it.
  const chosenMissing = !!model && !models.some((m) => m.id === model);
  const strayIsUnknown = chosenMissing && !modelsLoading && models.length > 0;

  const saveModels = async () => {
    setSaving(true);
    setSaved(null);
    try {
      const res = await settingsApi.saveModels({
        expectedProvider: ai.provider,
        provider,
        model,
        fallbackProvider: backup,
        fallbackModelPinned: backupModel,
      });
      setSaved(res);
      await mutate();
      // Anything picked while it was saving stays.
      setPicks((now) => (now === picks ? {} : now));
      toast.success(res.primary?.ok === false ? "Saved — but it didn't answer" : "Saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save that");
      void mutate();
    } finally {
      setSaving(false);
    }
  };

  const secretMark = markFor(ai, provider);
  const envVar = secretMark.envVar ?? "";

  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      setResult({ of: choice, ...(await settingsApi.test(provider, model)) });
    } catch (err) {
      setResult({
        of: choice,
        ok: false,
        message: err instanceof ApiError ? err.message : "Could not reach the provider",
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <SettingsCard
      id="ai"
      title="AI models"
      description="Keys stay on your server — the browser never sees them."
    >
      <Segmented
        ariaLabel="AI provider"
        value={provider}
        onChange={(next) => setPicks((p) => ({ ...p, provider: next === ai.provider ? undefined : next }))}
        options={PROVIDERS.map((p) => ({
          value: p,
          label: PROVIDER_LABEL[p],
        }))}
      />
      {switching ? (
        <p className="text-[12.5px] leading-snug text-warn">
          Not saved yet: {PROVIDER_LABEL[ai.provider]} keeps doing the work until you press Save and
          test below.
        </p>
      ) : null}

      {/* Keys live in Railway's service variables now — the app only reports
          whether one is there, never takes one. */}
      <div className="rounded-2xl border border-stroke bg-sunken px-3.5 py-3">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[13px] font-medium text-muted">{PROVIDER_LABEL[provider]} API key</span>
          <span
            className={cn(
              "text-[12px] font-medium",
              secretMark.set ? "text-ok" : "text-danger",
            )}
          >
            {secretMark.set ? "Set in Railway" : "Not set"}
          </span>
        </div>
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
          {secretMark.set ? (
            <>
              Read from <code className="font-mono text-[12px] text-ink">{envVar}</code> (ending{" "}
              {secretMark.last4}). To change it, edit that variable in Railway and press Deploy.
            </>
          ) : (
            <>
              In Railway, open your DoneX service → <span className="text-ink">Variables</span> → add{" "}
              <code className="font-mono text-[12px] text-ink">{envVar}</code> with your key, then
              press <span className="text-ink">Deploy</span>. It shows up here once DoneX has restarted.
            </>
          )}
        </p>
        {!secretMark.set && !switching && ai.fallbackProvider ? (
          <p className="mt-1.5 text-[12px] leading-snug text-warn">
            No {PROVIDER_LABEL[provider]} key — your {PROVIDER_LABEL[ai.fallbackProvider]} backup is doing
            all the work until you add one.
          </p>
        ) : null}
      </div>

      {provider === "custom" ? (
        <div className="space-y-3">
          <SavedInput
            label="Base URL"
            placeholder="https://openrouter.ai/api/v1"
            value={ai.customBaseUrl}
            onSave={(customBaseUrl) => patch({ ai: { customBaseUrl } })}
          />
          <SavedInput
            label="Model id"
            placeholder="meta-llama/llama-3.1-70b-instruct"
            value={ai.customModel}
            // This box and the model picker are one setting for Custom, so
            // a Save pressed straight from here sends what was typed.
            onType={pickModel}
            // The server moves ai.model with it while custom is the provider.
            onSave={(customModel) => patch({ ai: { customModel } })}
          />
          {switching && ai.fallbackProvider === "custom" ? (
            <p className="text-[12px] leading-snug text-warn">
              Custom is your backup now. These two save as you leave them, and it uses them at once.
            </p>
          ) : null}
        </div>
      ) : null}

      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[13px] font-medium text-muted">Model</span>
          <IconButton label="Refresh model list" size="sm" onClick={() => void refreshModels()}>
            <IconRefresh className={cn("h-4 w-4", modelsLoading && "animate-spin")} />
          </IconButton>
        </div>

        {modelsUnavailable || (!modelsLoading && models.length === 0) ? (
          <>
            <Input
              placeholder={MODEL_HINT[provider]}
              value={model}
              onChange={(e) => pickModel(e.target.value)}
            />
            <p className="mt-1.5 text-[12px] text-faint">
              Couldn’t list models — type the id yourself, or leave it blank for the newest.
            </p>
          </>
        ) : (
          <>
            <Select
              value={model}
              onChange={(e) => pickModel(e.target.value)}
              disabled={modelsLoading}
            >
              <option value="">Auto — pick the newest now</option>
              {chosenMissing ? (
                <option value={model}>
                  {model}
                  {strayIsUnknown ? " — not in this provider's list" : ""}
                </option>
              ) : null}
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </Select>
            {!model && !modelsLoading ? (
              <p className="mt-1.5 text-[12px] leading-snug text-faint">
                Picks the newest model when you save, then stays on it. A later release never
                switches you over by itself.
              </p>
            ) : null}
            {strayIsUnknown ? (
              <p className="mt-1.5 text-[12px] leading-snug text-warn">
                {PROVIDER_LABEL[provider]} didn’t list{" "}
                <span className="font-medium">{model}</span>. It is still what DoneX
                asks for — pick another if it has been retired, since calls to a model the
                provider won’t serve fall through to your backup model.
              </p>
            ) : null}
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" loading={testing} onClick={test}>
          Test connection
        </Button>
        {result?.of === choice ? (
          <span
            className={cn(
              "inline-flex items-center gap-1.5 text-[13px]",
              result.ok ? "text-ok" : "text-danger",
            )}
          >
            {result.ok ? (
              <IconCheck className="h-4 w-4" strokeWidth={2.6} />
            ) : (
              <IconX className="h-4 w-4" strokeWidth={2.6} />
            )}
            {result.message}
          </span>
        ) : null}
      </div>

      <Divider />

      <div>
        <FieldLabel>Backup model</FieldLabel>
        <p className="mb-2 text-[13px] leading-relaxed text-muted">
          If {PROVIDER_LABEL[provider]} fails — expired key, rate limit, outage — DoneX
          retries the same request elsewhere instead of giving up. Pick the provider, and
          the model on it, or leave the model on auto to follow whatever is newest there.
        </p>
        <div className="flex gap-2">
          <Select
            value={backup}
            // A pinned model belongs to its own provider and stays behind.
            onChange={(e) =>
              setPicks((p) => ({ ...p, backup: e.target.value as Picks["backup"], backupModel: undefined }))
            }
          >
            <option value="">No backup</option>
            {PROVIDERS
              // A standby on the main provider can't stand in for it, so it is
              // not offered. Making the backup the main one still shows it,
              // rather than silently reading "No backup".
              .filter((k) => k !== provider || k === backup)
              .map((k) => (
                <option key={k} value={k}>
                  {PROVIDER_LABEL[k]}
                  {k === provider ? " — same as the main one" : ""}
                </option>
              ))}
          </Select>
        </div>

        {backup && backup === provider ? (
          <p className="mt-2 text-[12px] leading-snug text-warn">
            {PROVIDER_LABEL[backup]} can’t stand in for itself. Pick another backup, or saving leaves
            you without one.
          </p>
        ) : backup ? (
          <div className="mt-2">
            <Select
              value={backupModel}
              onChange={(e) => setPicks((p) => ({ ...p, backup, backupModel: e.target.value }))}
              disabled={backupModelsLoading}
            >
              <option value="">
                {backup === "custom" && customBackupModel
                  ? `Auto — the Custom model id (${customBackupModel})`
                  : `Auto — newest ${PROVIDER_LABEL[backup]} model`}
              </option>
              {backupPinMissing ? (
                <option value={backupModel}>
                  {backupModel}
                  {!backupModelsLoading && backupModels.length > 0
                    ? " — not in this provider's list"
                    : ""}
                </option>
              ) : null}
              {backupModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </Select>
            <p className="mt-1.5 text-[12px] leading-snug text-faint">
              {backupModel
                ? "Pinned — failover uses exactly this, and won't move you off it."
                : backup === "custom" && customBackupModel
                  ? "Uses the model id set for Custom."
                  : "Follows whatever is newest there, re-checked daily."}
            </p>
          </div>
        ) : null}

        {backup && backup !== provider && !markFor(ai, backup).set ? (
          <p className="mt-2 text-[12px] leading-snug text-warn">
            The backup has no key — add {markFor(ai, backup).envVar} in Railway → Variables, or it
            can’t run.
          </p>
        ) : null}

        {settings.aiFallback ? (
          <p className="mt-2 rounded-xl bg-sunken px-3 py-2 text-[12px] leading-snug text-muted">
            Last used {relativeTime(settings.aiFallback.at)} — {settings.aiFallback.model}{" "}
            covered for {PROVIDER_LABEL[settings.aiFallback.from]}, which said:{" "}
            “{settings.aiFallback.reason}”
          </p>
        ) : null}
      </div>

      <Divider />

      {/* One explicit write for both choices, so "saved" is a thing that
          happened at a moment you chose rather than something to take on
          trust. What is actually in force is spelled out either way. */}
      <div>
        <div className="rounded-2xl border border-stroke bg-sunken px-3.5 py-3">
          <div className="text-[12px] font-semibold uppercase tracking-[0.08em] text-faint">
            In use right now
          </div>
          <div className="mt-1 text-[13.5px] leading-relaxed text-ink">
            {PROVIDER_LABEL[ai.provider]} ·{" "}
            <span className="font-medium">{inUse || NOT_PICKED_YET}</span>
          </div>
          <div className="mt-0.5 text-[13px] leading-relaxed text-muted">
            {ai.fallbackProvider
              ? `Backup: ${PROVIDER_LABEL[ai.fallbackProvider]}${
                  ai.fallbackModel ? ` · ${ai.fallbackModel}` : ""
                }${
                  ai.fallbackModelPinned
                    ? " (pinned)"
                    : ai.fallbackProvider === "custom" && customBackupModel
                      ? ""
                      : " (newest)"
                }`
              : "No backup"}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            loading={saving}
            disabled={!dirty}
            onClick={() => void saveModels()}
          >
            {dirty ? "Save and test" : "Saved"}
          </Button>
          {dirty ? (
            <span className="text-[13px] text-warn">Not saved yet</span>
          ) : null}
        </div>

        {saved ? (
          <div className="mt-3 space-y-1.5 rounded-2xl border border-stroke px-3.5 py-3">
            <p className="text-[13.5px] font-medium text-ink">
              Saved — {PROVIDER_LABEL[saved.saved.provider as AIProviderKind]} ·{" "}
              {saved.saved.model || NOT_PICKED_YET}
              {saved.saved.fallbackProvider
                ? `, backing up to ${PROVIDER_LABEL[saved.saved.fallbackProvider as AIProviderKind]}${
                    saved.saved.fallbackModel ? ` · ${saved.saved.fallbackModel}` : ""
                  }${
                    !saved.saved.fallbackAuto
                      ? " (pinned)"
                      : saved.saved.fallbackProvider === "custom" && customBackupModel
                        ? ""
                        : " (newest)"
                  }`
                : ", no backup"}
              .
            </p>
            {saved.note ? <p className="text-[12.5px] text-warn">{saved.note}</p> : null}
            {saved.primary ? <TestLine label="Main" result={saved.primary} /> : null}
            {saved.backup ? <TestLine label="Backup" result={saved.backup} /> : null}
          </div>
        ) : null}
      </div>
    </SettingsCard>
  );
}
