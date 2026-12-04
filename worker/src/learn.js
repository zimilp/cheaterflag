// Learned rules for the Missed-cheater round check — the same function as app/lib/roundCheck.js learnRules
// (app/test/learn.test.js checks the two agree). Feature minimums copied from FEATURES there.
export const FEATURE_MIN = {"hidPerMin":1.5,"hidNear":6,"lockPerMin":1,"visClose":35,"snapRate":30,"hsRate":70,"hidLongest":1,"hidSweepMax":6,"lockLongest":0.5,"lockSweepMax":8,"turnMax":25};
const FEATURES = Object.fromEntries(Object.entries(FEATURE_MIN).map(([k, min]) => [k, { min }]));
export function learnRules(positives, negatives, { minPos = 2, minRecall = 0.5 } = {}) {
  const rules = [];
  for (const f of Object.keys(FEATURES)) {
    const P = positives.map((p) => p && p[f]).filter((v) => v != null), N = negatives.map((p) => p && p[f]).filter((v) => v != null).sort((a, b) => a - b);
    if (P.length < minPos || N.length < 30) continue;
    // above 99.5% of normal players; while there are few of them to compare with, above every one of them, with margin
    const q = N.length >= 400 ? N[Math.floor(N.length * 0.995)] : N[N.length - 1] * (N.length >= 100 ? 1.1 : 1.25);
    const min = Math.max(FEATURES[f].min, q * 1.1);
    const recall = P.filter((v) => v >= min).length / P.length;
    if (recall >= minRecall) rules.push({ f, min: Math.round(min * 100) / 100, n: P.length, recall: Math.round(recall * 100) / 100, normalsAbove: N.filter((v) => v >= min).length, normals: N.length });
  }
  return rules;
}
