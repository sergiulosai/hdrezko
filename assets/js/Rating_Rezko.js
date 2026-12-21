/**
 * Конфигурация весов и порогов доверия
 */
const RATING_CONFIG = {
  sources: {
    hdrezka: { weight: 0.50, m: 150,  prior: 6.8 },
    kp:      { weight: 0.30, m: 1000, prior: 6.5 },
    imdb:    { weight: 0.20, m: 2000, prior: 6.5 }
  },
  globalM: 300,          // Порог суммы голосов для уверенного топа
  globalPrior: 6.5,      // Базовая линия для фильмов с малым числом голосов
  anomalyThreshold: 2.0, // Допустимый отрыв HDrezka от якорей (КП/IMDb)
  minHdPenaltyFactor: 0.5
};

/**
 * Расчёт совместного рейтинга HDrezka + Кинопоиск + IMDb
 *
 * @param {Object} data
 * @param {{rating: number, votes: number}} [data.hdrezka]
 * @param {{rating: number, votes: number}} [data.kp]
 * @param {{rating: number, votes: number}} [data.imdb]
 * @param {number} [data.localOverride] - Личная локальная оценка (многоразовая из GM_setValue/IndexedDB)
 * @returns {{
 *   score: number|null,
 *   display: string,
 *   totalVotes: number,
 *   confidence: string,
 *   anomalyDetected: boolean,
 *   usedSources: string[],
 *   tooltip: string
 * }}
 */
function calculateCombinedRating(data = {}) {
  // 1. Если есть личная многоразовая оценка — она имеет высший приоритет для UI
  const hasLocal = typeof data.localOverride === 'number' && data.localOverride > 0;

  // 2. Отбираем валидные источники и считаем байесовский R_i
  const valid = {};
  const usedSources = [];
  let totalVotes = 0;

  for (const [key, cfg] of Object.entries(RATING_CONFIG.sources)) {
    const src = data[key];
    if (!src || typeof src.rating !== 'number' || src.rating <= 0) continue;

    const votes = Math.max(0, Number(src.votes) || 0);
    const adjRating = (votes * src.rating + cfg.m * cfg.prior) / (votes + cfg.m);

    valid[key] = {
      raw: src.rating,
      votes,
      adj: adjRating,
      effWeight: cfg.weight
    };
    usedSources.push(key);
    totalVotes += votes;
  }

  // 3. Полный пропуск (рейтингов ещё нет нигде)
  if (usedSources.length === 0) {
    return {
      score: hasLocal ? Number(data.localOverride.toFixed(2)) : null,
      display: hasLocal ? data.localOverride.toFixed(1) : 'NEW',
      totalVotes: 0,
      confidence: hasLocal ? 'personal' : 'none',
      anomalyDetected: false,
      usedSources: [],
      tooltip: hasLocal ? `Личная оценка: ${data.localOverride.toFixed(1)}` : 'Нет оценок'
    };
  }

  // 4. Защита от аномального отрыва HDrezka от якорей (КП / IMDb)
  let anomalyDetected = false;
  if (valid.hdrezka && (valid.kp || valid.imdb)) {
    const anchors = [];
    if (valid.kp) anchors.push(valid.kp.adj);
    if (valid.imdb) anchors.push(valid.imdb.adj);

    const anchorAvg = anchors.reduce((a, b) => a + b, 0) / anchors.length;
    const diff = Math.abs(valid.hdrezka.adj - anchorAvg);

    if (diff > RATING_CONFIG.anomalyThreshold) {
      anomalyDetected = true;
      const penalty = Math.max(
        RATING_CONFIG.minHdPenaltyFactor,
        1 - (diff - RATING_CONFIG.anomalyThreshold) / 4
      );
      valid.hdrezka.effWeight *= penalty;
    }
  }

  // 5. Сырой взвешенный балл по доступным источникам
  let weightedSum = 0;
  let weightTotal = 0;
  for (const key of usedSources) {
    weightedSum += valid[key].effWeight * valid[key].adj;
    weightTotal += valid[key].effWeight;
  }
  const rawCombined = weightedSum / weightTotal;

  // 6. Глобальная поправка на сумму всех голосов (totalVotes)
  const finalScore = (totalVotes * rawCombined + RATING_CONFIG.globalM * RATING_CONFIG.globalPrior) /
                     (totalVotes + RATING_CONFIG.globalM);

  // 7. Оценка надёжности для UI-бейджа
  let confidence = 'low';
  if (totalVotes >= 5000 && usedSources.length >= 2) {
    confidence = 'high';
  } else if (totalVotes >= 500 || usedSources.length >= 2) {
    confidence = 'medium';
  }

  // Формируем наглядный тултип
  const parts = [];
  if (valid.hdrezka) parts.push(`HD: ${valid.hdrezka.raw.toFixed(1)} (${valid.hdrezka.votes})`);
  if (valid.kp)      parts.push(`KP: ${valid.kp.raw.toFixed(1)} (${valid.kp.votes})`);
  if (valid.imdb)    parts.push(`IMDb: ${valid.imdb.raw.toFixed(1)} (${valid.imdb.votes})`);

  let tooltip = `${parts.join(' · ')} | Σ голосов: ${totalVotes.toLocaleString('ru-RU')}`;
  if (anomalyDetected) tooltip += ' | ⚠ расхождение HDrezka';
  if (hasLocal) tooltip += ` | Моя оценка: ${data.localOverride.toFixed(1)}`;

  const effectiveDisplayScore = hasLocal ? data.localOverride : finalScore;

  return {
    score: Number(effectiveDisplayScore.toFixed(2)),
    display: effectiveDisplayScore.toFixed(1),
    totalVotes,
    confidence,
    anomalyDetected,
    usedSources,
    tooltip
  };
}
