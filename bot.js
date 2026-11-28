const http = require("http");

const BOT_TOKEN = "9208153652:AAFw6yyqlNIgCmobhFPgXe1zKFf00-AsW_I";
const CHAT_ID = "8753009686";
const DB_URL = "https://ulke-bulma-oyunu-default-rtdb.europe-west1.firebasedatabase.app";
const PORT = process.env.PORT || 3000;

// Gün sonu özet saati (Türkiye saati / sunucu saatine göre ayarlanabilir; aşağıda UTC+3 ayarlı)
const SUMMARY_HOUR = 22;
const SUMMARY_MINUTE = 0;

let seenFeedbackIds = new Set();
let isFirstFeedbackLoad = true;
let lastUpdateId = 0;
let lastSummaryDateKey = "";

http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("EknZbot aktif");
}).listen(PORT, () => {
  console.log(`Sunucu ${PORT} portunda çalışıyor.`);
});

async function sendTelegram(text) {
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  await fetch(url, {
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
  const scRes = await fetch(`${DB_URL}/scores.json`);
  const scData = await scRes.json();

  if (!scData || typeof scData !== "object") {
    return `${title}\n\nHenüz kayıtlı skor bulunmuyor.`;
  }

  const players = Object.entries(scData)
    .map(([key, item]) => ({
      name: (item && (item.name || item.player)) || key,
      score: Number(item && item.score ? item.score : 0)
    }))
    .sort((a, b) => b.score - a.score);

  if (players.length === 0) {
    return `${title}\n\nHenüz kayıtlı skor bulunmuyor.`;
  }

  const medals = ["1.", "2.", "3."];
  const lines = players.slice(0, 15).map((p, idx) => {
    const prefix = medals[idx] || `${idx + 1}.`;
    return `${prefix} ${p.name} — ${p.score} puan`;
  });

  return `${title}\n\n${lines.join("\n")}`;
}

async function pollTelegram() {
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${lastUpdateId + 1}`
    );
    const data = await res.json();
    if (!data.ok || !Array.isArray(data.result)) return;

    for (const upd of data.result) {
      lastUpdateId = Math.max(lastUpdateId, upd.update_id);
      const msgText = (upd.message?.text || "").trim().toLowerCase();
      const fromChatId = String(upd.message?.chat?.id || "");

      if (!msgText || fromChatId !== CHAT_ID) continue;

      if (msgText === "puan" || msgText === "puan tablosu" || msgText === "/puan") {
        const board = await getLeaderboardText("ANLIK PUAN TABLOSU");
        await sendTelegram(board);
      } else if (msgText === "merhaba" || msgText === "/start") {
        await sendTelegram(
          "Selam! Hazırım.\n\n• Anlık sıralama için: puan veya puan tablosu yaz.\n• Her gün 22:00'de otomatik gün sonu puan durumu atarım.\n• Yeni geri bildirimleri anında haber veririm."
        );
      }
    }
  } catch (err) {
    console.error("Telegram okuma hatası:", err.message);
  }
}

async function checkFeedbacksAndSummary() {
  try {
    // 1) Yeni geri bildirimleri kontrol et (skor artışlarında spam yapmaz)
    const fbRes = await fetch(`${DB_URL}/feedbacks.json`);
    const fbData = await fbRes.json();

    if (fbData && typeof fbData === "object") {
      for (const [id, item] of Object.entries(fbData)) {
        if (!seenFeedbackIds.has(id)) {
          seenFeedbackIds.add(id);
          if (!isFirstFeedbackLoad) {
            await sendTelegram(
              `Yeni Geri Bildirim!\nOyuncu: ${item.player || "Anonim"}\nSkor: ${item.score ?? 0}\nMesaj: ${item.message}`
            );
          }
        }
      }
    }
    isFirstFeedbackLoad = false;

    // 2) Gün sonu otomatik puan tablosu kontrolü (Türkiye saati 22:00)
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
  }
}

console.log("EknZbot bulutta çalışıyor...");
pollTelegram();
checkFeedbacksAndSummary();
setInterval(pollTelegram, 2500);
setInterval(checkFeedbacksAndSummary, 5000);
