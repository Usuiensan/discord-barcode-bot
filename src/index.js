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
import { config } from './config.js';
import { withSilentFlags } from './discordMessageOptions.js';
import { ensureDrugPriceIndex } from './drugPrice.js';
import {
  buildJanEmbedData,
  classifyJanCode,
  decodeBookCode,
  decodeInstoreCode,
  decodeMagazineCode,
  expectedCheckDigit,
  fetchMakerOwner,
  formatJanReply,
  gs1CheckDigit,
  gs1Country,
  isDiscountCode8,
  isJanPlusDiscount22,
  isValidGs1CheckDigit,
  isValidJanCheckDigit,
  loadJanCache,
  lookupJan,
  makerCodeOf,
  parseJanCodes,
  saveJanCache
} from './janLookup.js';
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

function formatDiscountSummary(discount, baseMarketPrice = null) {
  if (!discount?.isDiscountLabel) return '';
  if (discount.discountRate) {
    const ref = discount.basePrice ?? baseMarketPrice;
    const after = discount.finalPrice ?? (ref ? Math.round(ref * (100 - discount.discountRate) / 100) : null);
    return `${discount.discountRate}%引き${after ? `（割引後 約${after.toLocaleString('ja-JP')}円）` : ''}`;
  }
  if (discount.discountAmount) {
    const ref = discount.basePrice ?? baseMarketPrice;
    const after = discount.finalPrice ?? (ref ? Math.max(ref - discount.discountAmount, 0) : null);
    return `${discount.discountAmount.toLocaleString('ja-JP')}円引き${after ? `（値引後 約${after.toLocaleString('ja-JP')}円）` : ''}`;
  }
  const newPrice = discount.newPrice ?? discount.finalPrice;
  if (newPrice) {
    return `${discount.discountKind ?? '売価変更'} 約${newPrice.toLocaleString('ja-JP')}円`;
  }
  return `種別コード ${discount.discountTypeCode ?? '不明'}`;
}

function buildBarcodeInfoFields(jan, makerInfo = null) {
  const cls = classifyJanCode(jan);
  const is92 = (jan.length === 22 || jan.length === 24) && jan.startsWith('92');
  const wholeCheck = is92 || jan.length === 26 || isJanPlusDiscount22(jan) || (jan.length === 24 && jan.startsWith('0000'));
  const checkTarget = jan.length === 24 && !is92 && !jan.startsWith('0000') && !jan.startsWith('27')
    ? jan.slice(11)
    : jan.length === 20 && !jan.startsWith('09') && !jan.startsWith('15')
      ? jan.slice(0, 13)
      : jan.length === 18
        ? jan.slice(0, 13)
        : jan;
  const ok = is92 ? isValidGs1CheckDigit(jan) && isValidJanCheckDigit(jan.slice(-14, -1))
    : jan.length === 26 ? isValidGs1CheckDigit(jan) && isValidJanCheckDigit(jan.slice(0, 13))
    : isJanPlusDiscount22(jan) || isDiscountCode8(jan) ? true
    : (jan.length === 24 && jan.startsWith('27')) ? isValidJanCheckDigit(jan.slice(2, 15))
    : (jan.length === 24 && jan.startsWith('0000')) ? isValidGs1CheckDigit(jan) && isValidJanCheckDigit(jan.slice(4, 17))
    : (jan.length === 20 && jan.startsWith('09')) ? isValidGs1CheckDigit(jan) && isValidJanCheckDigit(jan.slice(2, 15))
    : (jan.length === 20 && jan.startsWith('15')) ? isValidGs1CheckDigit(jan)
    : isValidJanCheckDigit(checkTarget);
  const expected = wholeCheck ? gs1CheckDigit(jan.slice(0, -1)) : expectedCheckDigit(checkTarget);

  const fields = [
    { name: jan.length > 14 ? 'コード' : 'JAN', value: jan, inline: jan.length <= 14 },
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
    if (decoded.basePrice && decoded.finalPrice) {
      fields.push({ name: '価格', value: `約${decoded.basePrice.toLocaleString('ja-JP')}円 → 約${decoded.finalPrice.toLocaleString('ja-JP')}円`, inline: true });
    } else if (decoded.basePrice) {
      fields.push({ name: '元の価格', value: `約${decoded.basePrice.toLocaleString('ja-JP')}円`, inline: true });
    }
    if (decoded.discountDate) fields.push({ name: '値引き日', value: decoded.discountDate, inline: true });
    if (decoded.expiry) fields.push({ name: '消費期限', value: decoded.expiry, inline: true });
  } else if (decoded?.isTimeBarcode) {
    if (decoded.baseJan) fields.push({ name: '元JAN', value: decoded.baseJan, inline: true });
    if (decoded.expiry) fields.push({ name: '消費期限', value: decoded.expiry, inline: true });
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
  if (jan.length > 14 || jan.startsWith('192') || /(インストア|値引き|CVP|エコ割|NON-PLU)/.test(classifyJanCode(jan).kind)) return null;
  const code = makerCodeOf(jan);
  if (!code) return null;
  if (result?.maker && result.maker !== '不明') return { code, owner: result.maker };
  const cacheKey = 'owner:' + code;
  if (cache && typeof cache[cacheKey] === 'string') return { code, owner: cache[cacheKey] };
  const owner = /^(45|49)/.test(jan) ? await fetchMakerOwner(code, config.braveSearchApiKey).catch(() => '') : '';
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
    return;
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
      : finalInfo.cls.detail;
    if (detail) embed.setDescription(detail);
    await message.reply(withSilentFlags({ embeds: [embed], components, allowedMentions: { parse: [] } })).catch(() => {});
    return;
  }

  const data = buildJanEmbedData(result, makerInfo);
  const embed = new EmbedBuilder()
    .setTitle(data.title)
    .setColor(0x2b6cb0)
    .addFields(data.fields)
    .setFooter({ text: data.footer });

  if (discount?.isDiscountLabel) {
    embed.addFields({ name: discount.discountKind ?? '値引き', value: formatDiscountSummary(discount, result.price?.median), inline: true });
  }
  if (data.description) embed.setDescription(data.description);
  if (data.imageUrl) embed.setImage(data.imageUrl);
  if (data.url) embed.setURL(data.url);

  await message
    .reply(withSilentFlags({ embeds: [embed], components, allowedMentions: { parse: [] } }))
    .catch(async () => {
      await message.reply(withSilentFlags({ content: formatJanReply(result), allowedMentions: { parse: [] } })).catch(() => {});
    });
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

client.on(Events.MessageCreate, async (message) => {
  if (message.author?.bot) return;
  if (!barcodeChannelIds.has(message.channelId)) return;
  const parsedList = parseJanCodes(message.content ?? '');
  if (parsedList.length === 0) return;
  if (!parsedList.some((p) => p.checkDigitOk)) {
    for (const parsed of parsedList) await processBarcodeLookup(message, parsed);
    return;
  }
  await message.react('🔍').catch(() => {});
  enqueueLookup(async () => {
    for (const parsed of parsedList) {
      await processBarcodeLookup(message, parsed);
    }
    await message.react('✅').catch(() => {});
  });
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isButton() && interaction.customId.startsWith('barcode:print:')) {
    await handlePrintButton(interaction);
  }
});

client.login(config.discordToken);
