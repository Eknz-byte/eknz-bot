const http = require('http');

// ================= AYARLAR =================
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "BURAYA_BOT_TOKENINI_YAZ";
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID || "BURAYA_KENDI_CHAT_IDNI_YAZ";
const FIREBASE_DB_URL = "https://ulke-bulma-oyunu-default-rtdb.europe-west1.firebasedatabase.app";
// ===========================================

if (!TELEGRAM_BOT_TOKEN || TELEGRAM_BOT_TOKEN.includes("BURAYA_")) {
  console.error("UYARI: TELEGRAM_BOT_TOKEN ayarlanmamış!");
}

const TG_API = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;

let knownPlayers = new Set();
let knownFeedbacks = new Set();
let isFirstRun = true;
let lastUpdateId = 0;
let lastScheduledKey = "";

async function sendTelegram(chatId, text) {
  try {
    const maxLen = 4000;
    for (let i = 0; i < text.length; i += maxLen) {
      const part = text.slice(i, i + maxLen);
      const res = await fetch(`${TG_API}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: part,
          parse_mode: "HTML"
        })
      });
      const data = await res.json();
      if (!data.ok) {
        console.error("Telegram API reddetti:", data.description);
      }
    }
  } catch (err) {
    console.error("Telegram mesaj hatası:", err.message);
  }
}

async function fetchFirebase(path) {
  try {
    const res = await fetch(`${FIREBASE_DB_URL}/${path}.json`);
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.error(`Firebase okuma hatası (${path}):`, err.message);
    return null;
  }
}

async function getActivePlayersInfo() {
  const data = await fetchFirebase("activePlayers");
  if (!data) return { count: 0, names: [] };

  const now = Date.now();
  const activeNames = [];

  for (const [, info] of Object.entries(data)) {
    if (info && info.lastActive && (now - Number(info.lastActive) <= 120000)) {
      activeNames.push(info.playerName || "Misafir");
    }
  }

  return {
    count: activeNames.length,
    names: [...new Set(activeNames)]
  };
}

async function buildLeaderboardReport(limit = null) {
  const scoresData = await fetchFirebase("scores");
  const activeInfo = await getActivePlayersInfo();

  let msg = `🏆 <b>PUAN TABLOSU</b>\n`;
  msg += `🟢 Şu an aktif oyuncu: <b>${activeInfo.count}</b>`;
  if (activeInfo.names.length > 0) {
    msg += ` (${activeInfo.names.join(", ")})`;
  }
  msg += `\n\n`;

  if (!scoresData) {
    msg += "Henüz kayıtlı skor bulunmuyor.";
    return msg;
  }

  let sorted = Object.values(scoresData)
    .sort((a, b) => Number(b.score || 0) - Number(a.score || 0));

  if (typeof limit === "number" && limit > 0) {
    sorted = sorted.slice(0, limit);
  }

  msg += `Toplam oyuncu: <b>${sorted.length}</b>\n\n`;
  sorted.forEach((p, index) => {
    const medal = index === 0 ? "🥇" : index === 1 ? "🥈" : index === 2 ? "🥉" : `${index + 1}.`;
    msg += `${medal} <b>${p.name}</b> — ${Number(p.score || 0)} Puan\n`;
  });

  return msg;
}

async function checkDatabaseUpdates() {
  const scoresData = await fetchFirebase("scores");
  const feedbackData = await fetchFirebase("feedbacks");

  if (scoresData) {
    for (const [key, player] of Object.entries(scoresData)) {
      if (!knownPlayers.has(key)) {
        knownPlayers.add(key);
        if (!isFirstRun && player && player.name) {
          await sendTelegram(
            ADMIN_CHAT_ID,
            `🆕 <b>Yeni Oyuncu Girişi!</b>\n👤 İsim: <b>${player.name}</b>\n⭐ Başlangıç Skoru: ${Number(player.score || 0)}`
          );
        }
      }
    }
  }

  if (feedbackData) {
    for (const [key, fb] of Object.entries(feedbackData)) {
      if (!knownFeedbacks.has(key)) {
        knownFeedbacks.add(key);
        if (!isFirstRun && fb && fb.message) {
          await sendTelegram(
            ADMIN_CHAT_ID,
            `💬 <b>Yeni Geri Bildirim Geldi!</b>\n👤 Gönderen: <b>${fb.player || "Anonim"}</b>\n⭐ Skoru: ${Number(fb.score || 0)}\n📝 Mesaj: <i>${fb.message}</i>`
          );
        }
      }
    }
  }

  isFirstRun = false;
}

async function checkScheduledReports() {
  const nowTR = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Istanbul" }));
  const hour = nowTR.getHours();
  const minute = nowTR.getMinutes();
  const dateStr = `${nowTR.getFullYear()}-${nowTR.getMonth() + 1}-${nowTR.getDate()}`;

  if ((hour === 2 || hour === 22) && minute === 0) {
    const scheduleKey = `${dateStr}_${hour}`;
    if (lastScheduledKey !== scheduleKey) {
      lastScheduledKey = scheduleKey;
      const report = await buildLeaderboardReport(15);
      await sendTelegram(ADMIN_CHAT_ID, `⏰ <b>Saat ${String(hour).padStart(2, "0")}:00 Otomatik Raporu</b>\n\n${report}`);
    }
  }
}

async function pollTelegramCommands() {
  try {
    const res = await fetch(`${TG_API}/getUpdates?offset=${lastUpdateId + 1}&timeout=20`);
    const data = await res.json();

    if (!data.ok) {
      console.error("getUpdates hatası:", data.description);
    } else if (Array.isArray(data.result)) {
      for (const update of data.result) {
        lastUpdateId = update.update_id;
        const message = update.message;
        if (!message || !message.text) continue;

        const chatId = message.chat.id;
        const text = message.text.toLowerCase().trim();
        console.log(`Gelen mesaj [${chatId}]: ${message.text}`);

        if (
          text.includes("kaç kişi") ||
          text.includes("şuan kaç") ||
          text.includes("şu an kaç") ||
          text.includes("aktif") ||
          text === "/aktif"
        ) {
          const activeInfo = await getActivePlayersInfo();
          let reply = `🟢 Şu an oyunda <b>${activeInfo.count}</b> kişi aktif.`;
          if (activeInfo.names.length > 0) {
            reply += `\n👥 Oyuncular: <b>${activeInfo.names.join(", ")}</b>`;
          }
          await sendTelegram(chatId, reply);
        } else if (
          text.includes("sıralama") ||
          text.includes("puan") ||
          text.includes("skor") ||
          text === "/skor"
        ) {
          const report = await buildLeaderboardReport(null);
          await sendTelegram(chatId, report);
        } else if (text === "/start") {
          await sendTelegram(
            chatId,
            "🤖 Bot aktif!\n• 'Şu an kaç kişi oynuyor' yazarak canlı oyuncuları görebilirsin.\n• 'Puan' yazarak tüm puan listesini çekebilirsin."
          );
        }
      }
    }
  } catch (err) {
    console.error("Polling hatası:", err.message);
  }

  setTimeout(pollTelegramCommands, 1000);
}

const PORT = process.env.PORT || 3000;
http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Bot aktif ve calisiyor!");
}).listen(PORT, () => {
  console.log(`Sunucu ${PORT} portunda dinleniyor...`);
});

(async () => {
  console.log("Bot başlatılıyor, mevcut kayıtlar taranıyor...");
  await checkDatabaseUpdates();
  console.log(`Başlangıç taraması tamam: ${knownPlayers.size} oyuncu, ${knownFeedbacks.size} geri bildirim kayıtlı.`);

  setInterval(checkDatabaseUpdates, 5000);
  setInterval(checkScheduledReports, 20000);
  pollTelegramCommands();
})();
