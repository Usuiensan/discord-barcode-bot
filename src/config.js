import 'dotenv/config';

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optionalEnv(name, fallback) {
  const value = process.env[name]?.trim();
  return value || fallback;
}

function boolEnv(name, fallback) {
  const value = process.env[name]?.trim().toLowerCase();
  if (!value) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value);
}

function listEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) return [];
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

const barcodeChannelIds = [
  ...new Set([
    ...listEnv('BARCODE_CHANNEL_IDS'),
    ...listEnv('JAN_LOOKUP_CHANNEL_IDS')
  ])
];

export const config = {
  discordToken: requireEnv('DISCORD_TOKEN'),
  guildId: optionalEnv('DISCORD_GUILD_ID', ''),
  barcodeChannelIds,
  printQueueChannelId: optionalEnv('PRINT_QUEUE_CHANNEL_ID', ''),
  printQueueCommandPrefix: optionalEnv('PRINT_QUEUE_COMMAND_PREFIX', '!'),
  yahooAppId: optionalEnv('YAHOO_APP_ID', ''),
  rakutenAppId: optionalEnv('RAKUTEN_APP_ID', ''),
  braveSearchApiKey: optionalEnv('BRAVE_SEARCH_API_KEY', ''),
  geminiApiKey: optionalEnv('GEMINI_API_KEY', ''),
  geminiModel: optionalEnv('GEMINI_MODEL', 'gemini-3.5-flash-lite'),
  upcItemDbEnabled: boolEnv('UPCITEMDB_ENABLED', true),
  janCachePath: optionalEnv('JAN_CACHE_PATH', 'data/jan-cache.json'),
  drugPriceIndexPath: optionalEnv('DRUG_PRICE_INDEX_PATH', 'data/drug-price-index.json')
};
