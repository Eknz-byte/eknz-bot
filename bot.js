// Firebase /scores verisinden sıralama ve aktif oyuncu sayımı için yardımcı mantık
function getLeaderboardAndActive(scoresObj = {}, activeWindowMs = 10 * 60 * 1000) {
  const now = Date.now();
  const entries = Object.entries(scoresObj || {}).map(([key, val]) => {
    const data = typeof val === 'object' && val !== null ? val : { score: Number(val) || 0 };
    const name = data.name || data.username || key;
    const score = Number(data.score ?? data.puan ?? 0);
    const lastActive = Number(data.lastActive || data.updatedAt || data.timestamp || 0);
    const isActive = lastActive > 0 && (now - lastActive) <= activeWindowMs;
    return { name, score, lastActive, isActive };
  });

  const sorted = [...entries].sort((a, b) => b.score - a.score);
  const activePlayers = entries.filter((p) => p.isActive);
  return { sorted, activePlayers };
}

function formatLeaderboard(sorted) {
  if (!sorted.length) return 'Henüz kayıtlı oyuncu yok.';
  return '🏆 *Puan Tablosu*\n\n' + sorted
    .slice(0, 15)
    .map((p, i) => `${i + 1}. *${p.name}* — ${p.score} puan`)
    .join('\n');
}

function formatActiveCount(activePlayers) {
  if (!activePlayers.length) {
    return '👥 Şu an son 10 dakikada aktif oynayan kimse görünmüyor.';
  }
  const names = activePlayers.map((p) => `• ${p.name}`).join('\n');
  return `👥 *Şu an oynayan kişi sayısı:* *${activePlayers.length}*\n\n${names}`;
}

// Telegram mesaj işleyicisinde kullanım:
async function handleIncomingText(rawText, fetchScoresFn, sendReplyFn) {
  const text = (rawText || '').trim().toLowerCase();
  if (!text) return;

  if (text === 'puan' || text === '/puan') {
    const scores = await fetchScoresFn();
    const { sorted } = getLeaderboardAndActive(scores);
    await sendReplyFn(formatLeaderboard(sorted));
    return;
  }

  if (text.includes('şu an kaç') || text.includes('kaç kişi')) {
    const scores = await fetchScoresFn();
    const { activePlayers } = getLeaderboardAndActive(scores);
    await sendReplyFn(formatActiveCount(activePlayers));
  }
}

// Her gün 14:00 ve 22:00 (Türkiye saati) kontrolü:
let lastScheduledSlot = '';
function startScheduledLeaderboards(fetchScoresFn, broadcastFn) {
  setInterval(async () => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Istanbul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());

    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const slotKey = `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}`;

    if ((map.hour === '14' || map.hour === '22') && map.minute === '00' && lastScheduledSlot !== slotKey) {
      lastScheduledSlot = slotKey;
      const scores = await fetchScoresFn();
      const { sorted } = getLeaderboardAndActive(scores);
      await broadcastFn(`⏰ *${map.hour}:00 Puan Tablosu*\n\n` + formatLeaderboard(sorted));
    }
  }, 20 * 1000);
}
