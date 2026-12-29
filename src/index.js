import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Partials
} from 'discord.js';
import { formatDiscountSummary } from './barcodeSummary.js';
import { config } from './config.js';
import { withSilentFlags } from './discordMessageOptions.js';
import { ensureDrugPriceIndex } from './drugPrice.js';
import {
  buildJanEmbedData,
  classifyJanCode,
  decodeBookCode,
  decodeInstoreCode,
  decodeMagazineCode,
  fetchMakerOwner,
  formatJanReply,
  gs1Country,
  hasEstimatedInstorePrice,
  inspectCheckDigit,
  isIdentifiedResult,
  loadJanCache,
  lookupJan,
  lookupReactionEmoji,
  makerCodeOf,
  parseJanCodes,
  saveJanCache,
  singleUnitPrice
} from './janLookup.js';
import { collectImageBarcodeCodes, isImageAttachment, mergeBarcodeInputs } from './imageBarcode.js';
import { buildPrintQueueMessage } from './printQueueFormatter.js';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ],
  partials: [Partials.Channel, Partials.Message]
});

const barcodeChannelIds = new Set(config.barcodeChannelIds);
let janCache = null;
let drugPriceIndexPromise = null;
let janSaveChain = Promise.resolve();
const lookupQueue = [];
let lookupActive = 0;
const LOOKUP_MAX_CONCURRENT = 3;

function ensureDrugPriceIndexCached() {
  if (!drugPriceIndexPromise) {
    drugPriceIndexPromise = ensureDrugPriceIndex(config.drugPriceIndexPath).catch(() => null);
  }
  return drugPriceIndexPromise;
}

async function ensureJanCache() {
  if (!janCache) {
    janCache = await loadJanCache(config.janCachePath);
  }
  return janCache;
}

function saveJanCacheQueued(cache) {
  janSaveChain = janSaveChain.then(() => saveJanCache(config.janCachePath, cache)).catch(() => {});
  return janSaveChain;
}

function enqueueLookup(job) {
  lookupQueue.push(job);
  void pumpLookupQueue();
}

async function pumpLookupQueue() {
  if (lookupActive >= LOOKUP_MAX_CONCURRENT) return;
  const job = lookupQueue.shift();
  if (!job) return;
  lookupActive += 1;
  try {
    await job();
  } catch (error) {
    console.error('Barcode lookup job failed:', error);
  }
  lookupActive -= 1;
  void pumpLookupQueue();
}

function gs1LinkButton(jan) {
  return new ButtonBuilder()
    .setLabel('GS1でメーカー確認')
    .setStyle(ButtonStyle.Link)
    .setURL('https://www.gs1.org/services/verified-by-gs1?gtin=' + jan);
}

function buildPrintButton(code) {
  if (!config.printQueueChannelId) return null;
  return new ButtonBuilder()
    .setCustomId('barcode:print:' + code)
    .setLabel('バーコード印刷')
    .setEmoji('🏷️')
    .setStyle(ButtonStyle.Primary);
}

function buildBarcodeInfoFields(jan, makerInfo = null) {
  const cls = classifyJanCode(jan);
  const { ok, expected } = inspectCheckDigit(jan);

  const fields = [
    { name: jan.length > 14 ? 'コード' : jan.length === 14 ? 'GTIN-14' : 'JAN', value: jan, inline: jan.length <= 14 },
    { name: 'コード種別', value: cls.kind, inline: true },
    { name: 'チェックデジット', value: ok ? '✓ 一致' : '✗ 不一致' + (expected !== null ? `（末尾は ${expected} が正しい）` : ''), inline: true }
  ];
  const country = gs1Country(jan);
  if (country && country !== '日本' && !/(インストア|値引き|RCN|NON-PLU|エコ割|CVP|タイムバーコード)/.test(cls.kind)) {
    fields.push({ name: '発行国（GS1）', value: country, inline: true });
  }
  const magazine = decodeMagazineCode(jan);
  if (magazine) {
    fields.push({ name: '雑誌コード', value: magazine.magazineCode, inline: true });
    fields.push({ name: '発行', value: `${magazine.year}年 ${Number(magazine.issue)}月号（${magazine.format}）`, inline: true });
    if (magazine.price) fields.push({ name: '本体価格', value: `約${magazine.price.toLocaleString('ja-JP')}円`, inline: true });
  }
  const book = decodeBookCode(jan);
  if (book) {
    fields.push({ name: '書籍分類', value: book.classification, inline: true });
    fields.push({ name: '本体価格', value: `約${book.price.toLocaleString('ja-JP')}円`, inline: true });
  }
  const decoded = decodeInstoreCode(jan);
  if (decoded?.isDiscountLabel) {
    const what = formatDiscountSummary(decoded);
    if (decoded.baseJan) fields.push({ name: '元JAN', value: decoded.baseJan, inline: true });
    fields.push({ name: decoded.discountKind ?? '値引き', value: what + (decoded.estimated ? '（推定）' : ''), inline: true });
    if (decoded.basePrice && decoded.finalPrice != null) {
      fields.push({ name: '価格', value: `約${decoded.basePrice.toLocaleString('ja-JP')}円 → 約${decoded.finalPrice.toLocaleString('ja-JP')}円`, inline: true });
    } else if (decoded.basePrice) {
      fields.push({ name: '元の価格', value: `約${decoded.basePrice.toLocaleString('ja-JP')}円`, inline: true });
    }
    if (decoded.discountDate) fields.push({ name: '値引き日', value: decoded.discountDate, inline: true });
    if (decoded.expiry) fields.push({ name: '消費期限', value: decoded.expiry, inline: true });
  } else if (decoded?.isTimeBarcode) {
    if (decoded.baseJan) fields.push({ name: '元JAN', value: decoded.baseJan, inline: true });
    if (decoded.expiry) fields.push({ name: '消費期限', value: decoded.expiry, inline: true });
  } else if (decoded?.isFreshInstoreCode) {
    if (decoded.baseJan) fields.push({ name: 'インストアコード', value: decoded.baseJan, inline: true });
    if (decoded.price) {
      const label = decoded.priceCdValid ? '埋め込み価格（プライスCD一致）' : '埋め込み価格（推定）';
      fields.push({ name: label, value: `約${decoded.price.toLocaleString('ja-JP')}円`, inline: true });
    }
    if (decoded.expiry) fields.push({ name: '消費期限', value: decoded.expiry, inline: true });
    fields.push({ name: '見切り', value: 'なし', inline: true });
  } else if (decoded?.price) {
    const label = decoded.priceCdValid ? '埋め込み価格（プライスCD一致）' : '埋め込み価格（推定）';
    fields.push({ name: label, value: `約${decoded.price.toLocaleString('ja-JP')}円`, inline: true });
  }
  if (makerInfo?.code) {
    fields.push({ name: 'メーカーコード', value: makerInfo.code + (makerInfo.owner ? `（持ち主：${makerInfo.owner}）` : ''), inline: false });
  }
  return { cls, fields };
}

async function resolveMakerInfo(jan, result, cache) {
  const decoded = decodeInstoreCode(jan);
  if (decoded?.baseJan) jan = decoded.baseJan;
  if (jan.length > 14 || jan.startsWith('192') || /(インストア|値引き|CVP|エコ割|NON-PLU)/.test(classifyJanCode(jan).kind)) return null;
  const code = makerCodeOf(jan);
  if (!code) return null;
  if (result?.maker && result.maker !== '不明') return { code, owner: result.maker };
  // v2: entries cached by the old title heuristic could name a product
  // instead of the company, so they must not be read back.
  const cacheKey = 'owner:v2:' + code;
  if (cache && typeof cache[cacheKey] === 'string') return { code, owner: cache[cacheKey] };
  const owner = /^(45|49)/.test(code) ? await fetchMakerOwner(code, config.braveSearchApiKey).catch(() => '') : '';
  if (owner && cache) {
    cache[cacheKey] = owner;
    await saveJanCacheQueued(cache);
  }
  return { code, owner };
}

async function processBarcodeLookup(message, parsed) {
  const jan = parsed.jan;
  const info = buildBarcodeInfoFields(jan, { code: makerCodeOf(jan), owner: '' });
  if (!parsed.checkDigitOk) {
    const embed = new EmbedBuilder()
      .setTitle('チェックデジットが合いません')
      .setColor(0xc53030)
      .setDescription('末尾の数字が計算と一致しません。数字を確認してください。' + (info.cls.detail ? '\n' + info.cls.detail : ''))
      .addFields(info.fields);
    await message.reply(withSilentFlags({ embeds: [embed], allowedMentions: { parse: [] } })).catch(() => {});
    return false;
  }

  const cache = await ensureJanCache();
  const lookupTarget = parsed.twoRowDiscount?.baseJan ?? jan;
  const result = await lookupJan(lookupTarget, {
    yahooAppId: config.yahooAppId,
    rakutenAppId: config.rakutenAppId,
    braveToken: config.braveSearchApiKey,
    geminiApiKey: config.geminiApiKey,
    geminiModel: config.geminiModel,
    upcItemDbEnabled: config.upcItemDbEnabled,
    aeonEnabled: true,
    retailEnabled: true,
    pmdaEnabled: true,
    drugPriceIndex: await ensureDrugPriceIndexCached(),
    cache
  }).catch((error) => {
    console.error(`Barcode lookup failed for ${lookupTarget}:`, error);
    return null;
  });

  if (result && !result.doNotCache) {
    await saveJanCacheQueued(cache);
  }
  const makerInfo = await resolveMakerInfo(lookupTarget, result, cache);
  const discount = parsed.twoRowDiscount ?? decodeInstoreCode(jan);

  const buttons = [];
  const printBtn = buildPrintButton(result?.jan ?? lookupTarget);
  if (printBtn) buttons.push(printBtn);
  if (makerInfo?.code && !makerInfo.owner) buttons.push(gs1LinkButton(lookupTarget));
  const components = buttons.length > 0 ? [new ActionRowBuilder().addComponents(...buttons)] : [];

  if (!result) {
    const isSpecialCode = !info.cls.kind.startsWith('通常のJAN');
    const finalInfo = buildBarcodeInfoFields(jan, makerInfo);
    const embed = new EmbedBuilder()
      .setTitle(parsed.twoRowDiscount ? '2段値引きバーコード' : isSpecialCode ? finalInfo.cls.kind : '商品が見つかりませんでした')
      .setColor(0x718096)
      .addFields(finalInfo.fields);
    if (parsed.twoRowDiscount) {
      embed.addFields(
        { name: '復元元JAN', value: parsed.twoRowDiscount.baseJan, inline: true },
        { name: parsed.twoRowDiscount.discountKind ?? '値引き', value: formatDiscountSummary(parsed.twoRowDiscount), inline: true }
      );
    }
    const detail = finalInfo.cls.kind.startsWith('通常のJAN')
      ? '全ての引き先で商品を特定できませんでした。'
      : discount?.isDiscountLabel && discount.baseJan
        ? finalInfo.cls.detail + '\n元JANの商品・元の価格は全ての引き先で特定できませんでした。'
        : finalInfo.cls.detail;
    if (detail) embed.setDescription(detail);
    await message.reply(withSilentFlags({ embeds: [embed], components, allowedMentions: { parse: [] } })).catch(() => {});
    // No product name, but an in-store code whose embedded price could be
    // estimated still counts as success for the reaction.
    return hasEstimatedInstorePrice(jan, discount);
  }

  const data = buildJanEmbedData(result, makerInfo);
  const embed = new EmbedBuilder()
    .setTitle(data.title)
    .setColor(0x2b6cb0)
    .addFields(data.fields)
    .setFooter({ text: data.footer });

  if (discount?.isDiscountLabel) {
    embed.addFields({ name: discount.discountKind ?? '値引き', value: formatDiscountSummary(discount, singleUnitPrice(result.price)), inline: true });
  }
  if (data.description) embed.setDescription(data.description);
  if (data.imageUrl) embed.setImage(data.imageUrl);
  if (data.url) embed.setURL(data.url);

  await message
    .reply(withSilentFlags({ embeds: [embed], components, allowedMentions: { parse: [] } }))
    .catch(async () => {
      await message.reply(withSilentFlags({ content: formatJanReply(result), allowedMentions: { parse: [] } })).catch(() => {});
    });
  // Price unknown still counts as identified; only a missing product
  // (including the ISBN not-found notice) is a failure. An in-store code
  // with an estimable embedded price also counts as success.
  return isIdentifiedResult(result) || hasEstimatedInstorePrice(jan, discount);
}

async function handlePrintButton(interaction) {
  const jan = interaction.customId.slice('barcode:print:'.length);
  const flags = MessageFlags.Ephemeral | MessageFlags.SuppressNotifications;
  if (!config.printQueueChannelId) {
    await interaction.reply({ content: 'PRINT_QUEUE_CHANNEL_ID が未設定です。', flags });
    return;
  }
  await interaction.reply({ content: '印刷キューチャンネルへ送信しています…', flags });
  try {
    const channel = await client.channels.fetch(config.printQueueChannelId);
    if (!channel?.send) throw new Error('印刷キューチャンネルに送信できません');
    const cache = await ensureJanCache();
    let result = cache[jan] ?? null;
    if (!result) {
      const cls = classifyJanCode(jan);
      result = { jan, name: cls.kind, shortName: cls.kind, maker: '不明', price: null, imageUrl: '' };
    }
    const content = buildPrintQueueMessage(result, { prefix: config.printQueueCommandPrefix });
    const files = [];
    if (result.imageUrl) {
      const buf = await fetch(result.imageUrl, { signal: AbortSignal.timeout(8000) })
        .then(async (res) => (res.ok ? Buffer.from(await res.arrayBuffer()) : null))
        .catch(() => null);
      if (buf) files.push(new AttachmentBuilder(buf, { name: `${jan}.jpg` }));
    }
    await channel.send(withSilentFlags({ content, files, allowedMentions: { parse: [] } }));
    await interaction.editReply({ content: `印刷キューへ投稿しました：${result.shortName || result.name}` });
  } catch (error) {
    console.error('Failed to enqueue barcode print:', error);
    await interaction.editReply({ content: `印刷キューへの投稿に失敗しました：${error.message}` });
  }
}

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Logged in as ${readyClient.user.tag}`);
  console.log(`Watching barcode channels: ${[...barcodeChannelIds].join(', ') || '(none)'}`);
  console.log(`Print queue channel: ${config.printQueueChannelId || '(disabled)'}`);
});

const MAX_CODES_PER_MESSAGE = 10;

client.on(Events.MessageCreate, async (message) => {
  if (message.author?.bot) return;
  if (!barcodeChannelIds.has(message.channelId)) return;
  const imageAttachments = [...(message.attachments?.values() ?? [])].filter(isImageAttachment);
  const textParsedList = parseJanCodes(message.content ?? '');
  if (textParsedList.length === 0 && imageAttachments.length === 0) return;
  if (imageAttachments.length === 0 && !textParsedList.some((p) => p.checkDigitOk)) {
    const identified = [];
    for (const parsed of textParsedList) identified.push(await processBarcodeLookup(message, parsed));
    await message.react(lookupReactionEmoji(identified)).catch(() => {});
    return;
  }
  await message.react('🔍').catch(() => {});
  enqueueLookup(async () => {
    // Image-only posts work too: decode the barcodes in the attachments
    // and run them through the same analysis / lookup as typed codes.
    const { codes: imageCodes } = imageAttachments.length > 0
      ? await collectImageBarcodeCodes(imageAttachments)
      : { codes: [] };
    const parsedList = mergeBarcodeInputs(message.content ?? '', imageCodes);
    if (parsedList.length === 0) {
      await message
        .reply(withSilentFlags({
          content: '画像からバーコードを読み取れませんでした。バーコード全体が写った画像か、数字を直接送ってください。',
          allowedMentions: { parse: [] }
        }))
        .catch(() => {});
      await message.react('❌').catch(() => {});
      return;
    }
    if (parsedList.length > MAX_CODES_PER_MESSAGE) {
      await message
        .reply(withSilentFlags({
          content: `バーコードを${parsedList.length}件読み取りました。最初の${MAX_CODES_PER_MESSAGE}件だけ照会します。`,
          allowedMentions: { parse: [] }
        }))
        .catch(() => {});
    }
    const identified = [];
    for (const parsed of parsedList.slice(0, MAX_CODES_PER_MESSAGE)) {
      identified.push(await processBarcodeLookup(message, parsed));
    }
    await message.react(lookupReactionEmoji(identified)).catch(() => {});
  });
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isButton() && interaction.customId.startsWith('barcode:print:')) {
    await handlePrintButton(interaction);
  }
});

client.login(config.discordToken);
