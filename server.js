const express = require("express");

const app = express();
const PORT = process.env.PORT || 3000;

const SOURCE_API = "https://wtxmd52.macminim6.online/v1/txmd5/sessions";
const CACHE_TTL_MS = 1500; // Cache 1.5s giúp phản hồi nhanh, tránh gọi dồn API gốc

let cache = {
  data: null,
  expiresAt: 0,
};

function toTX(item) {
  if (item.resultTruyenThong === "TAI") return "T";
  if (item.resultTruyenThong === "XIU") return "X";
  if (typeof item.point === "number") return item.point >= 11 ? "T" : "X";
  return "X";
}

function analyzePattern(list) {
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error("Dữ liệu lịch sử rỗng");
  }

  // Sắp xếp theo id tăng dần (cũ -> mới)
  const ordered = [...list].sort((a, b) => Number(a.id ?? 0) - Number(b.id ?? 0));
  const latestSession = ordered[ordered.length - 1];
  const predictedSession = Number(latestSession.id) + 1;

  const seqArr = ordered.map(toTX);
  const recentPattern = seqArr.slice(-12).join("");

  // Tìm các lần xuất hiện trước đó của mẫu đuôi (ưu tiên độ dài 5 -> 2)
  const historyBeforeLatest = seqArr.slice(0, -1).join("");
  let matchedLen = 0;
  let countT = 0;
  let countX = 0;

  for (const len of [5, 4, 3, 2]) {
    if (seqArr.length < len) continue;
    const suffix = seqArr.slice(-len).join("");
    let t = 0;
    let x = 0;

    for (let i = 0; i <= historyBeforeLatest.length - len - 1; i++) {
      if (historyBeforeLatest.slice(i, i + len) === suffix) {
        const nextChar = historyBeforeLatest[i + len];
        if (nextChar === "T") t++;
        else if (nextChar === "X") x++;
      }
    }

    if (t + x > 0) {
      matchedLen = len;
      countT = t;
      countX = x;
      break;
    }
  }

  const recentT = [...recentPattern].filter((c) => c === "T").length;
  const recentX = recentPattern.length - recentT;

  let scoreT = 0;
  let scoreX = 0;
  let reason = "";

  if (matchedLen > 0) {
    const suffix = seqArr.slice(-matchedLen).join("");
    const totalMatch = countT + countX;
    const probT = countT / totalMatch;
    const probX = countX / totalMatch;

    scoreT = probT * 0.8 + (recentT / Math.max(recentPattern.length, 1)) * 0.2;
    scoreX = probX * 0.8 + (recentX / Math.max(recentPattern.length, 1)) * 0.2;

    const nextDominant = countT >= countX ? "T" : "X";
    const dominantCount = Math.max(countT, countX);
    reason = `Mẫu ${suffix} (${matchedLen} phiên) xuất hiện ${totalMatch} lần trước đó, sau đó ra ${nextDominant} ${dominantCount}/${totalMatch} lần; 12 phiên gần nhất: ${recentPattern}.`;
  } else {
    scoreT = recentT / Math.max(recentPattern.length, 1);
    scoreX = recentX / Math.max(recentPattern.length, 1);
    reason = `Chưa khớp mẫu lặp dài, dựa trên 12 phiên gần nhất (${recentPattern}): ${recentT}T - ${recentX}X.`;
  }

  const prediction = scoreT >= scoreX ? "T" : "X";
  const maxScore = Math.max(scoreT, scoreX);
  const sumScore = Math.max(scoreT + scoreX, 0.0001);

  const confidence = Number(
    Math.min(88, Math.max(50, (maxScore / sumScore) * 100)).toFixed(1)
  );

  return {
    phien_du_doan: predictedSession,
    du_doan: prediction,
    do_tin_cay: `${confidence}%`,
    patten: recentPattern,
    ly_do: reason,
  };
}

async function fetchSessions() {
  const now = Date.now();
  if (cache.data && cache.expiresAt > now) {
    return cache.data;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);

  try {
    const res = await fetch(SOURCE_API, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`API gốc trả về status ${res.status}`);
    }
    const json = await res.json();
    const list = Array.isArray(json) ? json : json.list;
    const result = analyzePattern(list);

    cache = {
      data: result,
      expiresAt: now + CACHE_TTL_MS,
    };
    return result;
  } finally {
    clearTimeout(timeout);
  }
}

app.get("/vanhoa", async (req, res) => {
  try {
    const data = await fetchSessions();
    res.json(data);
  } catch (err) {
    res.status(502).json({
      error: "Không thể lấy hoặc phân tích dữ liệu từ API gốc",
      detail: err.message,
    });
  }
});

app.get("/", (req, res) => {
  res.json({ status: "ok", source: SOURCE_API, endpoint: "/vanhoa" });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
