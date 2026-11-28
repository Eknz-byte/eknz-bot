const http = require("http");

const BOT_TOKEN = "9208153652:AAFw6yyqlNIgCmobhFPgXe1zKFf00-AsW_I";
const CHAT_ID = "8753009686";
const DB_URL = "https://ulke-bulma-oyunu-default-rtdb.europe-west1.firebasedatabase.app";
const PORT = process.env.PORT || 3000;

const SUMMARY_HOUR = 22;
const SUMMARY_MINUTE = 0;

let seenFeedbackIds = new Set();
let isFirstFeedbackLoad = true;

let seenPlayerKeys = new Set();
let isFirstPlayerLoad = true;

let lastUpdateId = 0;
let lastSummaryDateKey = "";
let isPolling = false;
let isChecking = false;

http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("EknZbot aktif");
}).listen(PORT, () => {
  console.log(`Sunucu ${PORT} portunda çalışıyor.`);
});

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function sendTelegram(text) {
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  await fetchJsonWithTimeout(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: CHAT_ID,
      text
    })
  });
}

function getTurkeyNow() {
  const now = new Date();
  const trTime = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  return {
    dateKey: trTime.toISOString().slice(0, 10),
    hour: trTime.getUTCHours(),
    minute: trTime.getUTCMinutes()
  };
}

async function getLeaderboardText(title = "GÜNCEL PUAN TABLOSU") {
  const scData = await fetchJsonWithTimeout(`${DB_URL}/scores.json`);

  if (!scData || typeof scData !== "object") {
    return `${title}\n\nHenüz kayıtlı skor bulunmuyor.`;
  }

  const players = Object.entries(scData)
    .map(([key, item]) => ({
      name: (item && (item.name || item.player)) || decodeURIComponent(key),
      score: Number(item && item.score ? item.score : 0)
    }))
    .sort((a, b) => b.score - a.score);

  if (players.length === 0) {
    return `${title}\n\nHenüz kayıtlı skor bulunmuyor.`;
  }

  const lines = players.slice(0, 15).map((p, idx) => `${idx + 1}. ${p.name} — ${p.score} puan`);
  return `${title}\n\n${lines.join("\n")}`;
}

async function pollTelegram() {
  if (isPolling) return;
  isPolling = true;
  try {
    const data = await fetchJsonWithTimeout(
      `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${lastUpdateId + 1}&timeout=0`
    );
    if (!data || !data.ok || !Array.isArray(data.result)) return;

    for (const upd of data.result) {
      lastUpdateId = Math.max(lastUpdateId, upd.update_id);
      const msgText = (upd.message?.text || "").trim().toLowerCase();
      const fromChatId = String(upd.message?.chat?.id || "");

      if (!msgText || fromChatId !== CHAT_ID) continue;

      if (msgText === "puan" || msgText === "puan tablosu" || msgText === "skor" || msgText === "/puan") {
        const board = await getLeaderboardText("ANLIK PUAN TABLOSU");
        await sendTelegram(board);
      } else if (msgText === "merhaba" || msgText === "/start") {
        await sendTelegram(
          "Selam! Hazırım.\n\n• Sadece yeni kullanıcı girişlerini haber veririm.\n• Skor artışlarında bildirim atmam.\n• Yeni geri bildirimleri iletirim.\n• 'puan' veya 'skor' yazarsan anlık tabloyu atarım."
        );
      }
    }
  } catch (err) {
    console.error("Telegram okuma hatası:", err.message);
  } finally {
    isPolling = false;
  }
}

async function checkEventsAndSummary() {
  if (isChecking) return;
  isChecking = true;
  try {
    // 1) Yalnızca yeni kullanıcı girişleri (skor güncellemelerinde mesaj atmaz)
    const scData = await fetchJsonWithTimeout(`${DB_URL}/scores.json`);
    if (scData && typeof scData === "object") {
      for (const [key, item] of Object.entries(scData)) {
        if (!seenPlayerKeys.has(key)) {
          seenPlayerKeys.add(key);
          if (!isFirstPlayerLoad) {
            const playerLabel = (item && (item.name || item.player)) || decodeURIComponent(key);
            await sendTelegram(`Yeni Kullanıcı Girişi!\nOyuncu: ${playerLabel}`);
          }
        }
      }
    }
    isFirstPlayerLoad = false;

    // 2) Yeni geri bildirimler
    const fbData = await fetchJsonWithTimeout(`${DB_URL}/feedbacks.json`);
    if (fbData && typeof fbData === "object") {
      for (const [id, item] of Object.entries(fbData)) {
        if (!seenFeedbackIds.has(id)) {
          seenFeedbackIds.add(id);
          if (!isFirstFeedbackLoad) {
            await sendTelegram(
              `Yeni Geri Bildirim!\nOyuncu: ${item.player || "Anonim"}\nMesaj: ${item.message}`
            );
          }
        }
      }
    }
    isFirstFeedbackLoad = false;

    // 3) Gün sonu otomatik puan tablosu (Türkiye saati 22:00)
    const tr = getTurkeyNow();
    if (
      tr.hour === SUMMARY_HOUR &&
      tr.minute === SUMMARY_MINUTE &&
      lastSummaryDateKey !== tr.dateKey
    ) {
      lastSummaryDateKey = tr.dateKey;
      const summaryText = await getLeaderboardText("GÜN SONU PUAN DURUMU");
      await sendTelegram(summaryText);
    }
  } catch (err) {
    console.error("Kontrol hatası:", err.message);
  } finally {
    isChecking = false;
  }
}

console.log("EknZbot bulutta çalışıyor...");
pollTelegram();
checkEventsAndSummary();
setInterval(pollTelegram, 3000);
setInterval(checkEventsAndSummary, 5000);
