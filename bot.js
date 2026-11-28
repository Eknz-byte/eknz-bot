const http = require("http");

const BOT_TOKEN = "9208153652:AAFw6yyqlNIgCmobhFPgXe1zKFf00-AsW_I";
let CHAT_ID = "8753009686";
const DB_URL = "https://ulke-bulma-oyunu-default-rtdb.europe-west1.firebasedatabase.app";
const PORT = process.env.PORT || 3000;

let seenFeedbackIds = new Set();
let lastScoresMap = new Map();
let isFirstLoad = true;
let lastUpdateId = 0;

http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("EknZbot aktif");
}).listen(PORT, () => {
  console.log(`Sunucu ${PORT} portunda çalışıyor.`);
});

async function sendTelegram(text) {
  if (!CHAT_ID) return;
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

async function pollTelegram() {
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${lastUpdateId + 1}`
    );
    const data = await res.json();
    if (!data.ok || !Array.isArray(data.result)) return;

    for (const upd of data.result) {
      lastUpdateId = Math.max(lastUpdateId, upd.update_id);
      const chatId = upd.message?.chat?.id || upd.callback_query?.message?.chat?.id;
      if (chatId && !CHAT_ID) {
        CHAT_ID = String(chatId);
        console.log("Chat ID bulundu:", CHAT_ID);
        await sendTelegram(`Bulut bağlantısı tamam! Chat ID: ${CHAT_ID}\nBilgisayarın kapalıyken de buradan haber vereceğim.`);
      }
    }
  } catch (err) {
    console.error("Telegram okuma hatası:", err.message);
  }
}

async function checkDatabase() {
  if (!CHAT_ID) return;
  try {
    const fbRes = await fetch(`${DB_URL}/feedbacks.json`);
    const fbData = await fbRes.json();

    if (fbData && typeof fbData === "object") {
      for (const [id, item] of Object.entries(fbData)) {
        if (!seenFeedbackIds.has(id)) {
          seenFeedbackIds.add(id);
          if (!isFirstLoad) {
            await sendTelegram(
              `Yeni Geri Bildirim!\nOyuncu: ${item.player || "Anonim"}\nSkor: ${item.score ?? 0}\nMesaj: ${item.message}`
            );
          }
        }
      }
    }

    const scRes = await fetch(`${DB_URL}/scores.json`);
    const scData = await scRes.json();

    if (scData && typeof scData === "object") {
      for (const [key, item] of Object.entries(scData)) {
        const currentScore = Number(item.score || 0);
        const prevScore = lastScoresMap.get(key);

        if (!isFirstLoad && (prevScore === undefined || currentScore > prevScore)) {
          await sendTelegram(
            `Skor Güncellendi!\nOyuncu: ${item.name || key}\nYeni Skor: ${currentScore} Puan`
          );
        }
        lastScoresMap.set(key, currentScore);
      }
    }

    isFirstLoad = false;
  } catch (err) {
    console.error("Veritabanı kontrol hatası:", err.message);
  }
}

console.log("Bulut bot başlatıldı. Telegram'da @EknZbot'a 'merhaba' yaz...");
pollTelegram();
checkDatabase();
setInterval(pollTelegram, 2500);
setInterval(checkDatabase, 4000);
