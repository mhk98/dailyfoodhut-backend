// Reads and writes the call center settings through the existing SiteSetting table (settingType "call_center").
const SiteSettingService = require("../siteSetting/siteSetting.service");
const { normalizeSettings } = require("./callCenter.settings");

const SETTING_TYPE = "call_center";

const getSettingsRow = async () => {
  const row = await SiteSettingService.getByType(SETTING_TYPE).catch(() => null);
  return normalizeSettings(row?.data);
};

const saveSettingsRow = async (settings) => {
  const clean = normalizeSettings(settings);
  await SiteSettingService.upsert(SETTING_TYPE, { data: clean });
  return clean;
};

module.exports = { SETTING_TYPE, getSettingsRow, saveSettingsRow };
