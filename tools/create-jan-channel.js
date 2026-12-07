import 'dotenv/config';
import { ChannelType, Client, GatewayIntentBits } from 'discord.js';

// Creates (or finds) the JAN lookup text channel in the configured guild and
// prints its ID. Put the printed ID into JAN_LOOKUP_CHANNEL_IDS in .env.
// Requires the bot to have the Manage Channels permission in that guild.
//
// Usage: node tools/create-jan-channel.js [channel-name]

const token = process.env.DISCORD_TOKEN?.trim();
const guildId = process.env.DISCORD_GUILD_ID?.trim();
const channelName = process.argv[2]?.trim() || 'jan検索';

if (!token) throw new Error('Missing DISCORD_TOKEN');
if (!guildId) throw new Error('Missing DISCORD_GUILD_ID');

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
await client.login(token);
try {
  const guild = await client.guilds.fetch(guildId);
  const channels = await guild.channels.fetch();
  const existing = channels.find(
    (channel) => channel && channel.type === ChannelType.GuildText && channel.name === channelName
  );
  if (existing) {
    console.log(`EXISTING ${existing.id} #${existing.name}`);
  } else {
    const created = await guild.channels.create({
      name: channelName,
      type: ChannelType.GuildText,
      topic: 'JANコード（8桁/13桁）を投稿すると、商品名・販売/製造・小売価格を通知なしで返します'
    });
    console.log(`CREATED ${created.id} #${created.name}`);
  }
} finally {
  client.destroy();
}
