const http = require('http');

// ================= AYARLAR =================
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "BURAYA_BOT_TOKENINI_YAZ";
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID || "BURAYA_KENDI_CHAT_IDNI_YAZ";
const FIREBASE_DB_URL = "https://ulke-bulma-oyunu-default-rtdb.europe-west1.firebasedatabase.app";
// ===========================================

if (!TELEGRAM_BOT_TOKEN || TELEGRAM_BOT_TOKEN.includes("BURAYA_")) {
  console.error("UYARI: TELEGRAM_BOT_TOKEN ayarlanmamış!");
}
if (!ADMIN_CHAT_ID || ADMIN_CHAT_ID.includes("BURAYA_")) {
  console.warn("UYARI: ADMIN_CHAT_ID ayarlanmamış! Yeni oyuncu/geri bildirim mesajları gitmez.");
}

const TG_API = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;

let knownPlayers = new Set();
let knownFeedbacks = new Set();
let isFirstRun = true;
let lastUpdateId = 0;
let lastScheduledKey = "";

async function sendTelegram(chatId, text) {
  if (!chatId || String(chatId).includes("BURAYA_")) {
    console.warn("Mesaj gönderilemedi: geçerli bir chatId yok.");
    return;
  }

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
  const now = Date.now();
  const activeNames = [];

  if (data && typeof data === "object") {
    for (const [key, info] of Object.entries(data)) {
      if (!info || typeof info !== "object") continue;

      const lastTs = Number(info.lastActive || info.timestamp || info.updatedAt || 0);
      const isRecent = lastTs > 0 && (now - lastTs <= 180000);
      const isExplicitOnline = info.online === true || info.active === true;

      if (isRecent || (isExplicitOnline && (!lastTs || now - lastTs <= 600000))) {
        activeNames.push(info.playerName || info.name || key || "Misafir");
      }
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

async function buildFeedbacksReport() {
  const feedbackData = await fetchFirebase("feedbacks");
  if (!feedbackData || typeof feedbackData !== "object") {
    return "💬 Henüz kayıtlı geri bildirim bulunmuyor.";
  }

  const items = Object.values(feedbackData).filter(fb => fb && fb.message);
  if (items.length === 0) {
    return "💬 Henüz kayıtlı geri bildirim bulunmuyor.";
  }

  let msg = `💬 <b>TÜM GERİ BİLDİRİMLER (${items.length})</b>\n\n`;
  items.forEach((fb, idx) => {
    msg += `${idx + 1}. <b>${fb.player || "Anonim"}</b> (⭐ ${Number(fb.score || 0)}): <i>${fb.message}</i>\n\n`;
  });

  return msg.trim();
}

async function checkDatabaseUpdates() {
  const scoresData = await fetchFirebase("scores");
  const feedbackData = await fetchFirebase("feedbacks");

  if (scoresData && typeof scoresData === "object") {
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

  if (feedbackData && typeof feedbackData === "object") {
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
          text.includes("feedback") ||
          text.includes("geri bildirim") ||
          text.includes("yorum") ||
          text === "/feedback"
        ) {
          const fbReport = await buildFeedbacksReport();
          await sendTelegram(chatId, fbReport);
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
            "🤖 Bot aktif!\n• 'Şu an kaç kişi oynuyor' yazarak canlı oyuncuları görebilirsin.\n• 'Puan' yazarak tüm puan listesini çekebilirsin.\n• 'Feedback' yazarak geçmiş geri bildirimleri görebilirsin."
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
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("OK");
  }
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
