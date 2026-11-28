import { PanelsTopLeft } from "lucide-react";
import {
  useTranslation,
  type HostEditorSectionProps,
} from "@termix-ssh/plugin-sdk/frontend";
import { FakeSwitch, SectionCard, SettingRow } from "@termix-ssh/plugin-sdk/ui";

type PluginSettingsForm = Record<string, Record<string, unknown>>;

/**
 * The host editor's WezTerm Monitor toggle.
 *
 * Writes into the form's pluginSettings for this plugin, which the editor
 * saves through the plugin's host settings route after the host itself. The
 * key matches the manifest's contributes.hostCapability.enableKey, so core and
 * this switch agree on where the flag lives.
 */
export function HostWeztermMonitorSection({
  form,
  updateForm,
}: HostEditorSectionProps) {
  const { t } = useTranslation();

  const settings = ((form?.pluginSettings as PluginSettingsForm | undefined)?.[
    "wezterm-monitor"
  ] ?? {}) as Record<string, unknown>;
  const enabled = settings.enableWeztermMonitor === true;

  const setSetting = (key: string, value: boolean) =>
    updateForm((current) => {
      const all = (current.pluginSettings ?? {}) as PluginSettingsForm;
      return {
        ...current,
        pluginSettings: {
          ...all,
          "wezterm-monitor": { ...all["wezterm-monitor"], [key]: value },
        },
      };
    });

  return (
    <SectionCard
      title={t("nav.weztermMonitor")}
      icon={<PanelsTopLeft className="size-3.5" />}
    >
      <div className="flex flex-col gap-4 py-3">
        <SettingRow
          label={t("settings.host.enable.label")}
          defaultKey="enableWeztermMonitor"
          description={t("settings.host.enable.description")}
        >
          <FakeSwitch
            checked={enabled}
            onChange={(value: boolean) => setSetting("enableWeztermMonitor", value)}
          />
        </SettingRow>
      </div>
    </SectionCard>
  );
}
