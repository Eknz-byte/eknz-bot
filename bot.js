const http = require('http');

// ================= AYARLAR =================
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "BURAYA_BOT_TOKENINI_YAZ";
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID || "8753009686";
const FIREBASE_DB_URL = "https://ulke-bulma-oyunu-default-rtdb.europe-west1.firebasedatabase.app";
// ===========================================

if (!TELEGRAM_BOT_TOKEN || TELEGRAM_BOT_TOKEN.includes("BURAYA_")) {
  console.error("UYARI: TELEGRAM_BOT_TOKEN ayarlanmamış!");
}
if (!ADMIN_CHAT_ID || ADMIN_CHAT_ID.includes("BURAYA_")) {
  console.warn("UYARI: ADMIN_CHAT_ID ayarlanmamış! Bildirim mesajları gitmez.");
}

const TG_API = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;

let knownPlayers = new Set();
let knownFeedbacks = new Set();
let knownFriendMsgIds = new Set();
let bestScoresByPlayer = new Map();
let isFirstRun = true;
let lastUpdateId = 0;
let lastScheduledKey = "";

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function sendTelegram(chatId, text) {
  if (!chatId || String(chatId).includes("BURAYA_")) {
    console.warn("Mesaj gönderilemedi: geçerli bir chatId yok.");
    return false;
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
        return false;
      }
    }
    return true;
  } catch (err) {
    console.error("Telegram mesaj hatası:", err.message);
    return false;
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

function getUniqueSortedScores(scoresData) {
  if (!scoresData || typeof scoresData !== "object") return [];

  const merged = [];
  const rawItems = Array.isArray(scoresData)
    ? scoresData.filter(Boolean)
    : Object.entries(scoresData).map(([id, val]) =>
        val && typeof val === "object" ? { id, ...val } : null
      ).filter(Boolean);

  for (const item of rawItems) {
    const name = String(item.name || item.playerName || "Oyuncu").trim() || "Oyuncu";
    const code = item.friendCode ? String(item.friendCode).trim() : "";
    const score = Number(item.score ?? item.bestScore ?? 0) || 0;
    const keyName = name.toLowerCase();

    const idx = merged.findIndex(
      m => (code && m.friendCode && m.friendCode === code) || m.name.toLowerCase() === keyName
    );

    if (idx >= 0) {
      merged[idx].score = Math.max(merged[idx].score, score);
      if (!merged[idx].friendCode && code) merged[idx].friendCode = code;
    } else {
      merged.push({ name, score, friendCode: code });
    }
  }

  return merged.sort((a, b) => b.score - a.score);
}

async function getActivePlayersInfo() {
  const data = await fetchFirebase("activePlayers");
  const now = Date.now();
  const activeNames = [];

  if (data && typeof data === "object") {
    for (const [key, info] of Object.entries(data)) {
      if (!info || typeof info !== "object") continue;

      const lastTs = Number(info.lastActive || info.timestamp || info.updatedAt || 0);
      const isRecent = lastTs > 0 && (now - lastTs <= 60000);
      const isExplicitOnline = info.online === true || info.active === true;

      if (isRecent && isExplicitOnline) {
        activeNames.push(String(info.playerName || info.name || key || "Misafir").trim());
      }
    }
  }

  const uniqueNames = [...new Set(activeNames.filter(Boolean))];
  return {
    count: uniqueNames.length,
    names: uniqueNames
  };
}

async function buildLeaderboardReport(limit = null) {
  const scoresData = await fetchFirebase("scores");
  const activeInfo = await getActivePlayersInfo();

  let msg = `🏆 <b>PUAN TABLOSU</b>\n`;
  msg += `🟢 Şu an aktif oyuncu: <b>${activeInfo.count}</b>`;
  if (activeInfo.names.length > 0) {
    msg += ` (${activeInfo.names.map(escapeHtml).join(", ")})`;
  }
  msg += `\n\n`;

  let sorted = getUniqueSortedScores(scoresData);
  if (!sorted.length) {
    msg += "Henüz kayıtlı skor bulunmuyor.";
    return msg;
  }

  const totalUnique = sorted.length;
  if (typeof limit === "number" && limit > 0) {
    sorted = sorted.slice(0, limit);
  }

  msg += `Toplam oyuncu: <b>${totalUnique}</b>\n\n`;
  sorted.forEach((p, index) => {
    const medal = index === 0 ? "🥇" : index === 1 ? "🥈" : index === 2 ? "🥉" : `${index + 1}.`;
    msg += `${medal} <b>${escapeHtml(p.name)}</b> — ${Number(p.score || 0)} Puan\n`;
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
    msg += `${idx + 1}. <b>${escapeHtml(fb.player || "Anonim")}</b>: <i>${escapeHtml(fb.message)}</i>\n\n`;
  });

  return msg.trim();
}

async function checkDatabaseUpdates() {
  const scoresData = await fetchFirebase("scores");
  const feedbackData = await fetchFirebase("feedbacks");
  const friendMsgsData = await fetchFirebase("friendMessages");

  const uniqueScores = getUniqueSortedScores(scoresData);
  const currentTopScore = uniqueScores.length > 0 ? uniqueScores[0].score : 0;

  if (scoresData && typeof scoresData === "object") {
    for (const [key, player] of Object.entries(scoresData)) {
      if (!player || typeof player !== "object") continue;
      const name = String(player.name || player.playerName || "Oyuncu").trim();
      const score = Number(player.score ?? player.bestScore ?? 0) || 0;
      const trackKey = player.friendCode ? `code_${player.friendCode}` : `name_${name.toLowerCase()}`;

      const isNewEntry = !knownPlayers.has(key);
      if (isNewEntry) {
        knownPlayers.add(key);
        if (!isFirstRun && name) {
          await sendTelegram(
            ADMIN_CHAT_ID,
            `🆕 <b>Yeni Oyuncu Girişi!</b>\n👤 İsim: <b>${escapeHtml(name)}</b>\n⭐ Başlangıç Skoru: ${score}`
          );
        }
      }

      const prevBest = bestScoresByPlayer.get(trackKey) ?? 0;
      if (!isFirstRun && score > prevBest) {
        const isNewRecord = score > currentTopScore;
        if (isNewRecord) {
          await sendTelegram(
            ADMIN_CHAT_ID,
            `🔥 <b>YENİ REKOR!</b>\n👑 Oyuncu: <b>${escapeHtml(name)}</b>\n🏆 Yeni Yüksek Skor: <b>${score}</b> Puan`
          );
        } else {
          await sendTelegram(
            ADMIN_CHAT_ID,
            `📈 <b>Yüksek Skor Güncellendi!</b>\n👤 Oyuncu: <b>${escapeHtml(name)}</b>\n⭐ Yeni Skor: <b>${score}</b> Puan`
          );
        }
      }

      if (score > prevBest) {
        bestScoresByPlayer.set(trackKey, score);
      } else if (!bestScoresByPlayer.has(trackKey)) {
        bestScoresByPlayer.set(trackKey, score);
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
            `💬 <b>Yeni Geri Bildirim Geldi!</b>\n👤 Gönderen: <b>${escapeHtml(fb.player || "Anonim")}</b>\n📝 Mesaj: <i>${escapeHtml(fb.message)}</i>`
          );
        }
      }
    }
  }

  if (friendMsgsData && typeof friendMsgsData === "object") {
    for (const [targetCode, msgsById] of Object.entries(friendMsgsData)) {
      if (!msgsById || typeof msgsById !== "object") continue;
      for (const [msgId, msgObj] of Object.entries(msgsById)) {
        const fullId = `${targetCode}_${msgId}`;
        if (!knownFriendMsgIds.has(fullId)) {
          knownFriendMsgIds.add(fullId);
          if (!isFirstRun && msgObj && msgObj.text) {
            await sendTelegram(
              ADMIN_CHAT_ID,
              `📩 <b>Arkadaş Mesajı</b>\n👤 Kimden: <b>${escapeHtml(msgObj.fromName || "Oyuncu")}</b> (#${escapeHtml(msgObj.fromCode || "?")})\n🎯 Kime: <b>#${escapeHtml(targetCode)}</b>\n💬 Mesaj: <i>${escapeHtml(msgObj.text)}</i>`
            );
          }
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
            reply += `\n👥 Oyuncular: <b>${activeInfo.names.map(escapeHtml).join(", ")}</b>`;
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
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("OK");
  }

  if (req.url === "/notify" && req.method === "POST") {
    let body = "";
    req.on("data", chunk => {
      body += chunk.toString();
      if (body.length > 10000) req.destroy();
    });
    req.on("end", async () => {
      try {
        const payload = JSON.parse(body || "{}");
        const player = escapeHtml(payload.player || "Oyuncu");
        const message = escapeHtml(payload.message || "");
        if (!message) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
          return res.end(JSON.stringify({ ok: false, error: "Mesaj boş olamaz." }));
        }
        await sendTelegram(ADMIN_CHAT_ID, `🔔 <b>Oyun Bildirimi</b>\n👤 Oyuncu: <b>${player}</b>\n💬 ${message}`);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ ok: false, error: "Geçersiz JSON." }));
      }
    });
    return;
  }

  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Bot aktif ve calisiyor!");
}).listen(PORT, () => {
  console.log(`Sunucu ${PORT} portunda dinleniyor...`);
});

(async () => {
  console.log("Bot başlatılıyor, mevcut kayıtlar taranıyor...");
  await checkDatabaseUpdates();
  console.log(
    `Başlangıç taraması tamam: ${knownPlayers.size} oyuncu kaydı, ${knownFeedbacks.size} geri bildirim, ${knownFriendMsgIds.size} arkadaş mesajı.`
  );

  setInterval(checkDatabaseUpdates, 5000);
  setInterval(checkScheduledReports, 20000);
  pollTelegramCommands();
})();
