// The order a learner saw a shuffled module test in, so their answers can be matched to the questions.
// Admin → Courses can shuffle a test's questions (shq) and / or options (sho). The portal shuffles them the same way for
// the same learner every time (public/index.html, qzShuf: seeded by the learner's email and the test id), and saves the
// answers in that shown order. New results also carry the order itself (shownOrder); for results saved before that,
// quizOrder() works it out again exactly as the portal does.

// portal test id from the quiz key: course1_module3_quiz → m3q, course6_module2_quiz → c6_m2q (as public/api-names.js)
export function portalQuizId(quizKey) {
  const m = /^course(\d+)_module(\d+)_quiz$/.exec(String(quizKey));
  return !m ? String(quizKey) : m[1] === '1' ? 'm' + m[2] + 'q' : 'c' + m[1] + '_m' + m[2] + 'q';
}

// → { questionOrder: [original question index for each shown position], optionOrder: [[original option index …] …] }
//   or null when the test is not shuffled
export function quizOrder(email, quizId, questions, { shq, sho } = {}) {
  if (!(shq || sho) || !Array.isArray(questions)) return null;
  let h = 2166136261;
  const k = String(email || '') + '|' + quizId;
  for (let i = 0; i < k.length; i++) { h ^= k.charCodeAt(i); h = Math.imul(h, 16777619); }
  const rnd = () => {
    h = (h + 0x6D2B79F5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const mix = (n) => {
    const a = Array.from({ length: n }, (_, j) => j);
    for (let j = n - 1; j > 0; j--) { const r = Math.floor(rnd() * (j + 1)); [a[j], a[r]] = [a[r], a[j]]; }
    return a;
  };
  const same = (n) => Array.from({ length: n }, (_, j) => j);
  const questionOrder = shq ? mix(questions.length) : same(questions.length);
  const optionOrder = questionOrder.map((qi) => { const n = ((questions[qi] || {}).options || []).length; return sho ? mix(n) : same(n); });
  return { questionOrder, optionOrder };
}

// an order saved by the portal, if it fits these questions
export function savedOrder(o, questions) {
  if (!o || !Array.isArray(o.questionOrder) || o.questionOrder.length !== questions.length) return null;
  const q = o.questionOrder, n = questions.length;
  if (new Set(q).size !== n || q.some((i) => !Number.isInteger(i) || i < 0 || i >= n)) return null;
  const opts = Array.isArray(o.optionOrder) ? o.optionOrder : [];
  const optionOrder = q.map((qi, i) => {
    const len = ((questions[qi] || {}).options || []).length, x = opts[i];
    return Array.isArray(x) && x.length === len && new Set(x).size === len && x.every((j) => Number.isInteger(j) && j >= 0 && j < len) ? x : Array.from({ length: len }, (_, j) => j);
  });
  return { questionOrder: q, optionOrder };
}
