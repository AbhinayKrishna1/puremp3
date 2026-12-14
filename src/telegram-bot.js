/**
 * Audio Slice Lab — Zero-Cost Telegram Bot & Mini App Brain
 * Runs inside Cloudflare Workers (/api/telegram/setup & /api/telegram/webhook).
 * Replies to all slash commands, natural-language audio prompts, inline category menus,
 * and forwarded audio/voice/video drops with 1-tap Telegram Mini App launchers (?tg=1).
 */

export const TELEGRAM_BOT_COMMANDS = [
  { command: 'start', description: 'Open the 15 in 1 Audio and Vocal Studio' },
  { command: 'karaoke', description: 'Remove singer voice from any song with AI' },
  { command: 'vocals', description: 'Keep only clear voice and remove music' },
  { command: 'sing', description: 'Record or add your voice over music' },
  { command: 'bass', description: 'Boost heavy DJ bass and live concert sound' },
  { command: 'sangeet', description: 'Mix songs smoothly for wedding or stage dance' },
  { command: 'cut', description: 'Cut and join favorite parts of a song' },
  { command: 'whatsapp', description: 'Convert WhatsApp voice note to MP3' },
  { command: 'video', description: 'Extract clean MP3 audio from any video' },
  { command: 'compress', description: 'Make large audio files smaller in size' },
  { command: 'help', description: 'Show tips and all 15 audio tools' },
];

const TG_TOOLS = [
  {
    cmd: 'karaoke',
    slug: '/vocal-remover-karaoke-maker',
    cat: 'enhance',
    btn: '🎤 Remove Voice (Karaoke)',
    title: 'AI Vocal Remover & Karaoke Maker',
    tip: 'Removes the singer’s voice from any song using Studio AI while keeping drums, bass, and instruments crisp. Adjust Voice % and Music % live before saving MP3.',
    nextCmds: ['sing', 'bass'],
    keywords: ['karaoke', 'remove voice', 'remove vocal', 'remove singer', 'instrumental', 'backing track', 'without voice', 'minus one'],
  },
  {
    cmd: 'vocals',
    slug: '/extract-vocals-remove-music',
    cat: 'enhance',
    btn: '🗣️ Keep Only Voice (AI)',
    title: 'Remove Background Music (Keep Only Voice)',
    tip: 'Strips loud background music from songs, videos, or speeches with Studio AI so you hear only the clean singing or spoken voice.',
    nextCmds: ['sing', 'louder'],
    keywords: ['remove music', 'keep only voice', 'isolate vocal', 'extract vocal', 'acapella', 'a cappella', 'background music', 'only singing'],
  },
  {
    cmd: 'sing',
    slug: '/add-voice-over-music',
    cat: 'cut',
    btn: '🎙️ Sing / Voice Over Music',
    title: 'Sing Over Karaoke or Add Voice Over Music',
    tip: 'Pick any background song or karaoke track, record live with your mic (or upload a saved voice note), balance Voice & Music volume, and add studio vocal echo.',
    nextCmds: ['bass', 'karaoke'],
    keywords: ['sing', 'voice over', 'voiceover', 'record voice', 'add voice', 'my voice', 'overlay voice', 'podcast intro', 'mic over'],
  },
  {
    cmd: 'bass',
    slug: '/bass-booster-concert-audio',
    cat: 'enhance',
    btn: '🔊 DJ Bass & Live Concert',
    title: 'Bass Booster, Live Concert & 8D Audio',
    tip: 'Upgrade any song with 4 instant studio modes: Warm Car Stereo Bass, Heavy DJ Sub-Bass, Front-Row Live Stadium Concert Hall, or 8D Moving Headphone Surround.',
    nextCmds: ['cut', 'sangeet'],
    keywords: ['bass', 'concert', '8d', 'subwoofer', 'dj', 'stadium', 'surround', 'car audio', 'live hall', 'punchy'],
  },
  {
    cmd: 'sangeet',
    slug: '/dance-song-mashup-maker',
    cat: 'cut',
    btn: '💃 Mix Dance / Sangeet',
    title: 'Mix & Join Songs for Dance or Wedding Sangeet',
    tip: 'Pick the best hook from multiple songs, reorder tracks, match volumes automatically, and blend transitions with smooth DJ crossfades into 1 stage-ready MP3.',
    nextCmds: ['bass', 'cut'],
    keywords: ['sangeet', 'wedding', 'dance', 'medley', 'mashup', 'join songs', 'combine songs', 'merge songs', 'choreography', 'stage'],
  },
  {
    cmd: 'cut',
    slug: '/multi-part-mp3-cutter',
    cat: 'cut',
    btn: '✂️ Cut & Join Song Parts',
    title: 'Multi-Part Song & Ringtone Cutter',
    tip: 'Trim exact start/end timestamps—or cut multiple favorite sections from 1 song and merge them smoothly (or download separate clips).',
    nextCmds: ['bass', 'sangeet'],
    keywords: ['cut', 'trim', 'slice', 'ringtone', 'clip', 'part of song', 'split', 'shorten'],
  },
  {
    cmd: 'whatsapp',
    slug: '/whatsapp-opus-to-mp3',
    cat: 'convert',
    btn: '💬 WhatsApp Voice → MP3',
    title: 'WhatsApp Voice Note (.opus) to MP3',
    tip: 'Turns WhatsApp .opus / .ogg voice notes into universal MP3 files that play everywhere—100% privately on your phone.',
    nextCmds: ['louder', 'sing'],
    keywords: ['whatsapp', 'opus', 'ogg', 'voice note', 'waptt', 'forwarded voice'],
  },
  {
    cmd: 'video',
    slug: '/mp4-video-to-mp3',
    cat: 'convert',
    btn: '🎬 Video → MP3 Audio',
    title: 'Extract MP3 Audio from Video (MP4 / MOV)',
    tip: 'Extracts crystal-clear MP3 audio from any phone video, screen recording, or lecture video locally—even large videos well over 20 MB!',
    nextCmds: ['karaoke', 'cut'],
    keywords: ['video', 'mp4', 'mov', 'mkv', 'webm', 'reel to mp3', 'extract audio'],
  },
  {
    cmd: 'm4a',
    slug: '/iphone-m4a-to-mp3',
    cat: 'convert',
    btn: '📱 Voice Recording → MP3',
    title: 'iPhone Voice Memo (.M4A / WAV) to MP3',
    tip: 'Converts Apple Voice Memos (.m4a), WAV, AAC, and FLAC recordings into standard MP3 files in seconds.',
    nextCmds: ['louder', 'silence'],
    keywords: ['iphone', 'm4a', 'wav', 'flac', 'aac', 'voice memo', 'recording to mp3'],
  },
  {
    cmd: 'compress',
    slug: '/compress-mp3-size',
    cat: 'convert',
    btn: '📉 Make Audio Smaller',
    title: 'Shrink Audio File Under 5 MB / 10 MB / 25 MB',
    tip: 'Automatically calculates the cleanest bitrate so long recordings fit strict email, WhatsApp, Discord, or portal upload size limits.',
    nextCmds: ['silence', 'cut'],
    keywords: ['compress', 'smaller', 'shrink', 'reduce size', 'mb', 'email limit', 'file size', 'too large'],
  },
  {
    cmd: 'louder',
    slug: '/mp3-volume-booster',
    cat: 'enhance',
    btn: '📢 Make Quiet Audio Louder',
    title: 'Volume Booster with Speaker Protection',
    tip: 'Boosts faint lectures, quiet voice notes, or low-volume songs up to 4x louder with soft-clip limiting so voices stay clear without distortion.',
    nextCmds: ['silence', 'mono'],
    keywords: ['quiet', 'louder', 'low volume', 'boost volume', 'amplify', 'faint', 'cant hear'],
  },
  {
    cmd: 'silence',
    slug: '/remove-silence-from-audio',
    cat: 'enhance',
    btn: '⏭️ Remove Long Pauses',
    title: 'Automatic Silence & Dead-Air Remover',
    tip: 'Detects and trims long silent gaps from lectures, interviews, and voice memos while keeping natural breathing room between sentences.',
    nextCmds: ['louder', 'compress'],
    keywords: ['silence', 'pause', 'pauses', 'dead air', 'empty space', 'gaps', 'lecture'],
  },
  {
    cmd: 'mono',
    slug: '/fix-one-ear-audio-mono',
    cat: 'enhance',
    btn: '🎧 Fix One-Ear Sound',
    title: 'Fix Audio Playing in Only One Ear',
    tip: 'Balances left-only or right-only microphone recordings so clear sound plays evenly in both left and right earphones.',
    nextCmds: ['louder', 'silence'],
    keywords: ['one ear', 'left ear', 'right ear', 'both ears', 'mono', 'single ear', 'one side'],
  },
  {
    cmd: 'speed',
    slug: '/slowed-and-reverb-maker',
    cat: 'enhance',
    btn: '🌙 Slowed + Reverb / Speed',
    title: 'Change Song Speed & Studio Reverb',
    tip: 'Create dreamy Slowed + Reverb mixes, nightcore speed-ups, or slower dance practice tracks in your browser.',
    nextCmds: ['bass', 'loop'],
    keywords: ['slowed', 'reverb', 'speed', 'faster', 'slower', 'tempo', 'lofi', 'nightcore'],
  },
  {
    cmd: 'loop',
    slug: '/audio-looper',
    cat: 'cut',
    btn: '🔁 Repeat Song or Mantra',
    title: 'Seamless Song, Beat & Mantra Looper',
    tip: 'Repeats a chant, mantra, meditation bell, or beat 2x to 108x into one smooth continuous MP3 file.',
    nextCmds: ['cut', 'compress'],
    keywords: ['loop', 'repeat', 'mantra', 'chant', '108', 'meditation', 'again and again'],
  },
];

const TOOL_BY_CMD = new Map(TG_TOOLS.map((t) => [t.cmd, t]));

function buildMiniAppUrl(siteUrl, path = '/') {
  const base = String(siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${cleanPath}?tg=1`;
}

function makeToolButton(label, siteUrl, slug, isPrivateChat) {
  const targetUrl = buildMiniAppUrl(siteUrl, slug);
  return isPrivateChat
    ? { text: label, web_app: { url: targetUrl } }
    : { text: label, url: targetUrl };
}

function buildMainStudioKeyboard(siteUrl, isPrivateChat) {
  return {
    inline_keyboard: [
      [
        makeToolButton('🎤 Remove Voice (Karaoke)', siteUrl, '/vocal-remover-karaoke-maker', isPrivateChat),
        makeToolButton('🎙️ Sing Over Music', siteUrl, '/add-voice-over-music', isPrivateChat),
      ],
      [
        makeToolButton('🔊 DJ Bass & Concert', siteUrl, '/bass-booster-concert-audio', isPrivateChat),
        makeToolButton('💃 Mix Dance / Sangeet', siteUrl, '/dance-song-mashup-maker', isPrivateChat),
      ],
      [
        makeToolButton('✂️ Cut & Join Song', siteUrl, '/multi-part-mp3-cutter', isPrivateChat),
        makeToolButton('💬 WhatsApp → MP3', siteUrl, '/whatsapp-opus-to-mp3', isPrivateChat),
      ],
      [
        makeToolButton('🎬 Video → MP3', siteUrl, '/mp4-video-to-mp3', isPrivateChat),
        makeToolButton('🗣️ Keep Only Voice', siteUrl, '/extract-vocals-remove-music', isPrivateChat),
      ],
      [
        { text: '📂 Cut & Mix (4)', callback_data: 'tgcat:cut' },
        { text: '🔄 Convert (4)', callback_data: 'tgcat:convert' },
        { text: '✨ Enhance (7)', callback_data: 'tgcat:enhance' },
      ],
      [makeToolButton('🚀 Open Full 15-in-1 Audio Studio', siteUrl, '/', isPrivateChat)],
    ],
  };
}

function buildSingleToolReply(tool, siteUrl, isPrivateChat, introPrefix = '') {
  const followUps = (tool.nextCmds || [])
    .map((c) => TOOL_BY_CMD.get(c))
    .filter(Boolean)
    .map((t) => makeToolButton(t.btn, siteUrl, t.slug, isPrivateChat));

  const rows = [[makeToolButton(`Open ${tool.btn} →`, siteUrl, tool.slug, isPrivateChat)]];
  if (followUps.length) rows.push(followUps);
  rows.push([makeToolButton('🧰 View All 15 Tools', siteUrl, '/', isPrivateChat)]);

  const prefix = introPrefix ? `${introPrefix}\n\n` : '';
  const text = `${prefix}*${escapeTgMarkdown(tool.title)}*\n${escapeTgMarkdown(tool.tip)}\n\nTap below to launch it right inside Telegram:`;
  return { text, reply_markup: { inline_keyboard: rows } };
}

function escapeTgMarkdown(str) {
  return String(str || '').replace(/([_*`\[])/g, '\\$1');
}

function buildCategoryReply(catId, siteUrl, isPrivateChat) {
  const titles = {
    cut: '✂️ Cut, Sing & Mix Tools',
    convert: '🔄 Audio & Video Format Converters',
    enhance: '✨ AI Vocals, Bass & Audio Repair',
  };
  const tools = TG_TOOLS.filter((t) => t.cat === catId);
  const rows = [];
  for (let i = 0; i < tools.length; i += 2) {
    const pair = tools.slice(i, i + 2).map((t) => makeToolButton(t.btn, siteUrl, t.slug, isPrivateChat));
    rows.push(pair);
  }
  rows.push([{ text: '⬅️ Back to Main Menu', callback_data: 'tgcat:home' }]);
  const lines = tools.map((t) => `• *${escapeTgMarkdown(t.title)}*`).join('\n');
  return {
    text: `*${escapeTgMarkdown(titles[catId] || 'Audio Tools')}*\n\n${lines}\n\nTap any tool below to open it inside Telegram:`,
    reply_markup: { inline_keyboard: rows },
  };
}

function matchPromptIntent(rawText) {
  const q = String(rawText || '').toLowerCase().trim();
  if (!q) return null;

  let bestTool = null;
  let bestScore = 0;

  for (const tool of TG_TOOLS) {
    let score = 0;
    for (const kw of tool.keywords) {
      if (q.includes(kw)) {
        score += kw.includes(' ') ? 4 : 2;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestTool = tool;
    }
  }
  return bestScore > 0 ? bestTool : null;
}

async function callTelegramApi(botToken, method, payload, fetcher = globalThis.fetch) {
  const res = await fetcher(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => null);
  return { ok: Boolean(res.ok && data && data.ok), status: res.status, data };
}

export async function deriveTelegramWebhookSecret(botToken, hmacSha256Hex) {
  return (await hmacSha256Hex(botToken, 'audioslicelab-tg-webhook-v1')).slice(0, 48);
}

export async function handleTelegramSetup({ env, siteUrl, cleanSecret, hmacSha256Hex, jsonResponse, fetcher = globalThis.fetch }) {
  const botToken = cleanSecret(env.TELEGRAM_BOT_TOKEN);
  if (!botToken) {
    return jsonResponse(503, {
      ok: false,
      error: 'Add TELEGRAM_BOT_TOKEN in Cloudflare Dashboard -> Workers -> puremp3 -> Settings -> Variables and secrets first.',
    });
  }

  const secretToken = await deriveTelegramWebhookSecret(botToken, hmacSha256Hex);
  const cleanSite = String(siteUrl || 'https://audioslicelab.com').replace(/\/+$/, '');
  const webhookUrl = `${cleanSite}/api/telegram/webhook`;
  const miniAppUrl = `${cleanSite}/?tg=1`;

  const meRes = await callTelegramApi(botToken, 'getMe', {}, fetcher);
  if (!meRes.ok) {
    return jsonResponse(401, {
      ok: false,
      error: 'TELEGRAM_BOT_TOKEN was rejected by Telegram. Double-check the token from @BotFather.',
    });
  }

  const hookRes = await callTelegramApi(
    botToken,
    'setWebhook',
    {
      url: webhookUrl,
      secret_token: secretToken,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false,
    },
    fetcher
  );
  if (!hookRes.ok) {
    return jsonResponse(502, {
      ok: false,
      error: (hookRes.data && hookRes.data.description) || 'Failed to register Telegram webhook.',
    });
  }

  await callTelegramApi(botToken, 'setMyCommands', { commands: TELEGRAM_BOT_COMMANDS }, fetcher);
  await callTelegramApi(
    botToken,
    'setChatMenuButton',
    {
      menu_button: {
        type: 'web_app',
        text: 'Open Studio',
        web_app: { url: miniAppUrl },
      },
    },
    fetcher
  );

  const username = (meRes.data && meRes.data.result && meRes.data.result.username) || '';
  return jsonResponse(200, {
    ok: true,
    bot_username: username ? `@${username}` : '',
    webhook_url: webhookUrl,
    mini_app_url: miniAppUrl,
    commands_registered: TELEGRAM_BOT_COMMANDS.length,
    message: 'Telegram Bot webhook, 11 commands, and Mini App button are active!',
  });
}

export async function handleTelegramWebhook({
  request,
  body,
  env,
  siteUrl,
  cleanSecret,
  hmacSha256Hex,
  timingSafeEqualStr,
  jsonResponse,
  fetcher = globalThis.fetch,
}) {
  const botToken = cleanSecret(env.TELEGRAM_BOT_TOKEN);
  if (!botToken) {
    return jsonResponse(503, { ok: false, error: 'Telegram bot token is not configured.' });
  }

  const expectedSecret = await deriveTelegramWebhookSecret(botToken, hmacSha256Hex);
  const providedSecret = String(request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '').trim();
  if (!timingSafeEqualStr(providedSecret, expectedSecret)) {
    return jsonResponse(401, { ok: false, error: 'Unauthorized Telegram webhook signature.' });
  }

  // 1. Interactive Category Menu Callback Buttons
  if (body && body.callback_query) {
    const cq = body.callback_query;
    const cqData = String(cq.data || '');
    const msg = cq.message;
    const chatId = msg && msg.chat && msg.chat.id;
    const isPrivate = !msg || !msg.chat || msg.chat.type === 'private';

    await callTelegramApi(botToken, 'answerCallbackQuery', { callback_query_id: cq.id }, fetcher);

    if (chatId && cqData.startsWith('tgcat:')) {
      const cat = cqData.slice(6);
      if (cat === 'home') {
        await callTelegramApi(
          botToken,
          'sendMessage',
          {
            chat_id: chatId,
            parse_mode: 'Markdown',
            text: '*Audio Slice Lab — 15-in-1 Studio*\nPick a tool below or type what you want to do (e.g. _"boost bass"_, _"sing over song"_, _"mix sangeet songs"_):',
            reply_markup: buildMainStudioKeyboard(siteUrl, isPrivate),
          },
          fetcher
        );
      } else {
        const view = buildCategoryReply(cat, siteUrl, isPrivate);
        await callTelegramApi(
          botToken,
          'sendMessage',
          {
            chat_id: chatId,
            parse_mode: 'Markdown',
            text: view.text,
            reply_markup: view.reply_markup,
          },
          fetcher
        );
      }
    }
    return jsonResponse(200, { ok: true });
  }

  const msg = body && body.message;
  const chatId = msg && msg.chat && msg.chat.id;
  if (!msg || !chatId) {
    return jsonResponse(200, { ok: true });
  }

  const isPrivate = msg.chat.type === 'private';
  const firstName = escapeTgMarkdown((msg.from && msg.from.first_name) || 'there');

  // 2. Forwarded or Uploaded Audio / Voice Note / Video Detection
  const isVoice = Boolean(msg.voice);
  const isVideo = Boolean(msg.video || msg.video_note || (msg.document && /^video\//i.test(msg.document.mime_type || '')));
  const isAudio = Boolean(msg.audio || (msg.document && /^audio\//i.test(msg.document.mime_type || '')));

  if (isVoice || isVideo || isAudio) {
    const mediaLabel = isVoice ? 'voice note' : isVideo ? 'video' : 'song / audio file';
    const keyboard = isVoice
      ? {
          inline_keyboard: [
            [
              makeToolButton('💬 Convert Voice → MP3', siteUrl, '/whatsapp-opus-to-mp3', isPrivate),
              makeToolButton('🎙️ Put Voice Over Music', siteUrl, '/add-voice-over-music', isPrivate),
            ],
            [
              makeToolButton('📢 Make Voice Louder', siteUrl, '/mp3-volume-booster', isPrivate),
              makeToolButton('⏭️ Remove Long Pauses', siteUrl, '/remove-silence-from-audio', isPrivate),
            ],
            [makeToolButton('🧰 Open All 15 Tools', siteUrl, '/', isPrivate)],
          ],
        }
      : isVideo
        ? {
            inline_keyboard: [
              [
                makeToolButton('🎬 Video → MP3 Audio', siteUrl, '/mp4-video-to-mp3', isPrivate),
                makeToolButton('🗣️ Remove Music (Keep Voice)', siteUrl, '/extract-vocals-remove-music', isPrivate),
              ],
              [
                makeToolButton('🎤 Remove Voice (Karaoke)', siteUrl, '/vocal-remover-karaoke-maker', isPrivate),
                makeToolButton('🔊 Boost Bass & Concert', siteUrl, '/bass-booster-concert-audio', isPrivate),
              ],
              [makeToolButton('🧰 Open All 15 Tools', siteUrl, '/', isPrivate)],
            ],
          }
        : {
            inline_keyboard: [
              [
                makeToolButton('🎤 Remove Voice (Karaoke)', siteUrl, '/vocal-remover-karaoke-maker', isPrivate),
                makeToolButton('🔊 DJ Bass & Concert', siteUrl, '/bass-booster-concert-audio', isPrivate),
              ],
              [
                makeToolButton('🎙️ Sing Over This Song', siteUrl, '/add-voice-over-music', isPrivate),
                makeToolButton('✂️ Cut & Join Parts', siteUrl, '/multi-part-mp3-cutter', isPrivate),
              ],
              [
                makeToolButton('💃 Mix Dance Medley', siteUrl, '/dance-song-mashup-maker', isPrivate),
                makeToolButton('🌙 Slowed + Reverb', siteUrl, '/slowed-and-reverb-maker', isPrivate),
              ],
            ],
          };

    await callTelegramApi(
      botToken,
      'sendMessage',
      {
        chat_id: chatId,
        parse_mode: 'Markdown',
        text: `Got your *${mediaLabel}*! 🎧\n\nAudio Slice Lab processes directly inside your phone's Mini App (so your audio stays private and even *100 MB+ files* work with zero upload wait).\n\nSave the file to your phone if needed, then tap what you want to do:`,
        reply_markup: keyboard,
      },
      fetcher
    );
    return jsonResponse(200, { ok: true });
  }

  const rawText = String(msg.text || msg.caption || '').trim();
  if (!rawText) {
    return jsonResponse(200, { ok: true });
  }

  // 3. Slash Commands (/start, /karaoke, /bass, /sing, /sangeet, /help, etc.)
  if (rawText.startsWith('/')) {
    const [cmdToken, ...restArgs] = rawText.split(/\s+/);
    const cmd = cmdToken.slice(1).split('@')[0].toLowerCase();
    const startArg = (restArgs[0] || '').toLowerCase();

    if (cmd === 'start' && TOOL_BY_CMD.has(startArg)) {
      const reply = buildSingleToolReply(TOOL_BY_CMD.get(startArg), siteUrl, isPrivate);
      await callTelegramApi(
        botToken,
        'sendMessage',
        { chat_id: chatId, parse_mode: 'Markdown', text: reply.text, reply_markup: reply.reply_markup },
        fetcher
      );
      return jsonResponse(200, { ok: true });
    }

    if (cmd === 'start') {
      await callTelegramApi(
        botToken,
        'sendMessage',
        {
          chat_id: chatId,
          parse_mode: 'Markdown',
          text: `Hi *${firstName}*! 👋 Welcome to *Audio Slice Lab*.\n\nEdit songs, remove vocals with Studio AI, record your voice over music, boost heavy DJ & live concert bass, or mix dance medleys—fast and private right inside Telegram.\n\n*Tap a tool below or type what you want to do:*`,
          reply_markup: buildMainStudioKeyboard(siteUrl, isPrivate),
        },
        fetcher
      );
      return jsonResponse(200, { ok: true });
    }

    if (cmd === 'help') {
      await callTelegramApi(
        botToken,
        'sendMessage',
        {
          chat_id: chatId,
          parse_mode: 'Markdown',
          text:
            `*All 15 Audio Slice Lab Tools:*\n\n` +
            `*Cut & Mix:*\n` +
            `• /cut — Cut & join multiple parts of a song\n` +
            `• /sangeet — Mix songs for wedding Sangeet or dance\n` +
            `• /sing — Sing or record voice over music\n` +
            `• /loop — Repeat song, beat, or mantra\n\n` +
            `*AI & Sound Enhancement:*\n` +
            `• /karaoke — Remove singer's voice (AI Karaoke)\n` +
            `• /vocals — Remove background music (Keep Voice)\n` +
            `• /bass — DJ Sub-Bass, Live Concert & 8D Audio\n` +
            `• /louder — Boost quiet voice/lecture volume\n` +
            `• /silence — Remove long pauses automatically\n` +
            `• /mono — Fix one-ear sound to both ears\n` +
            `• /speed — Slowed + Reverb & speed changer\n\n` +
            `*Format & Size Converters:*\n` +
            `• /whatsapp — WhatsApp .opus voice note to MP3\n` +
            `• /video — MP4 / MOV phone video to MP3\n` +
            `• /m4a — iPhone .m4a / WAV recording to MP3\n` +
            `• /compress — Shrink audio under 5–25 MB\n\n` +
            `💡 _Tip: You can also just type naturally, like "boost bass for concert" or "mix 3 dance songs"!_`,
          reply_markup: buildMainStudioKeyboard(siteUrl, isPrivate),
        },
        fetcher
      );
      return jsonResponse(200, { ok: true });
    }

    if (cmd === 'pro' || cmd === 'pass') {
      await callTelegramApi(
        botToken,
        'sendMessage',
        {
          chat_id: chatId,
          parse_mode: 'Markdown',
          text:
            `*Audio Slice Lab Pro Pass (30 Days • No Auto-Renew)*\n\n` +
            `• Mix 3+ songs in Sangeet & Dance Medleys\n` +
            `• 50 mins/day Studio AI Vocal & Music Separation\n` +
            `• Batch-convert multiple files to ZIP at once\n` +
            `• 100% Ad-Free Studio experience\n\n` +
            `Already bought a pass on UPI/Card? Open the studio and tap *Pro Pass -> Restore Pass* anytime!`,
          reply_markup: {
            inline_keyboard: [[makeToolButton('✨ Open Studio & Manage Pro Pass', siteUrl, '/', isPrivate)]],
          },
        },
        fetcher
      );
      return jsonResponse(200, { ok: true });
    }

    if (TOOL_BY_CMD.has(cmd)) {
      const reply = buildSingleToolReply(TOOL_BY_CMD.get(cmd), siteUrl, isPrivate);
      await callTelegramApi(
        botToken,
        'sendMessage',
        { chat_id: chatId, parse_mode: 'Markdown', text: reply.text, reply_markup: reply.reply_markup },
        fetcher
      );
      return jsonResponse(200, { ok: true });
    }
  }

  // 4. Natural-Language Prompt Matching
  if (/\b(pro pass|restore pass|paid|upi|razorpay|price|pricing)\b/i.test(rawText)) {
    await callTelegramApi(
      botToken,
      'sendMessage',
      {
        chat_id: chatId,
        parse_mode: 'Markdown',
        text:
          `*Pro Pass & Instant Recovery*\nYou can unlock or restore your 30-Day Pro Pass right inside the Mini App—tap *Pro Pass* in the top-right corner, then choose *Paid via UPI / Card? Restore Pass* if you already purchased!`,
        reply_markup: {
          inline_keyboard: [[makeToolButton('✨ Open Audio Studio', siteUrl, '/', isPrivate)]],
        },
      },
      fetcher
    );
    return jsonResponse(200, { ok: true });
  }

  const matchedTool = matchPromptIntent(rawText);
  if (matchedTool) {
    const reply = buildSingleToolReply(
      matchedTool,
      siteUrl,
      isPrivate,
      `✨ *Best tool for that:*`
    );
    await callTelegramApi(
      botToken,
      'sendMessage',
      { chat_id: chatId, parse_mode: 'Markdown', text: reply.text, reply_markup: reply.reply_markup },
      fetcher
    );
    return jsonResponse(200, { ok: true });
  }

  // Friendly fallback for general greetings ("hi", "hello", etc.)
  await callTelegramApi(
    botToken,
    'sendMessage',
    {
      chat_id: chatId,
      parse_mode: 'Markdown',
      text: `Hi *${firstName}*! 🎵 Tell me what you want to do with your song or voice recording—for example:\n• _"Remove voice from song for karaoke"_\n• _"Sing over background music"_\n• _"Add heavy DJ or concert bass"_\n• _"Mix songs for wedding Sangeet"_\n\nOr pick any tool directly below:`,
      reply_markup: buildMainStudioKeyboard(siteUrl, isPrivate),
    },
    fetcher
  );
  return jsonResponse(200, { ok: true });
}
