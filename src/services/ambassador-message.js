// The welcome message for an approved ambassador (Admin → Ambassadors → Send message). It speaks for the company:
// no name of a person, neither the ambassador's nor the sender's. The benefits are those of the "Student ambassador benefits" sheet.
const LEVELS = [['Starter ambassador', '5%'], ['Active ambassador (30+ paid sales)', '7.5%'], ['Top ambassador (50+ paid sales)', '10%']];
const BENEFITS = [
  ['Career value', 'Internship unlock at 70% course progress, with priority review for top performers.'],
  ['Sponsored skill course', 'InGage sponsors one of its courses, for example after your first 5 verified sales or an onboarding milestone.'],
  ['Referral discount', 'Students who join with your referral code get a 2% discount.'],
  ['Placement support', 'Assured internship and placement support.'],
  ['Recognition', 'Certificate, recommendation letter, leaderboard, Ambassador of the Month, and a path to Campus Lead and Regional Lead.'],
  ['Perks', 'Free hackathon prep bundle for the top 10 ambassadors.'],
];
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function ambassadorMessage({ company, origin, ambassadorType, referralCode }) {
  const student = ambassadorType !== 'faculty', role = student ? 'Student Ambassador' : 'Faculty Ambassador';
  const link = `${origin}/courses?ref=${encodeURIComponent(referralCode)}`, page = `${origin}/${ambassadorType}-ambassador`;
  const hello = `We are happy to have you as a ${role} of ${company}!`;
  const share = `Share this link with ${student ? 'your friends' : 'your students'}. Everyone who joins with it is added to your members.`;
  const follow = 'See who joined and how they are learning:';

  const text = [`Dear ${role},`, '', hello, '', 'Your ambassador link:', link, `Your referral code: ${referralCode}`, '', share, '',
    ...(student ? ['YOUR BENEFITS', 'Commission on verified paid sales:', ...LEVELS.map(([a, b]) => `- ${a}: ${b}`), '', ...BENEFITS.map(([a, b]) => `- ${a}: ${b}`), ''] : []),
    follow, page, '', 'Thank you,', `Team ${company}`].join('\n');

  const p = (t, more = '') => `<p style="margin:0 0 14px;${more}">${t}</p>`;
  const html = `<!doctype html><html lang="en"><body style="margin:0;padding:20px 10px;background:#f3f6fa;font:15px/1.55 Arial,sans-serif;color:#1f2d44">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#fff;border-radius:12px;overflow:hidden">
<tr><td style="background:#0b3272;color:#fff;padding:20px 26px;font-size:20px;font-weight:bold">${esc(company)}</td></tr>
<tr><td style="padding:26px">${p(`Dear ${role},`)}${p(esc(hello), 'font-size:18px;font-weight:bold;color:#0b3272')}${p(share)}
<p style="margin:0 0 12px"><a href="${esc(link)}" style="display:inline-block;background:#0b3272;color:#fff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:24px">Open your ambassador link</a></p>
${p(`<a href="${esc(link)}" style="color:#15428f;word-break:break-all">${esc(link)}</a><br>Your referral code: <b>${esc(referralCode)}</b>`)}
${student ? `<h2 style="margin:24px 0 10px;font-size:17px;color:#0b3272">Your benefits</h2>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f8ec;border-radius:8px;margin:0 0 14px"><tr><td colspan="2" style="padding:12px 14px 4px"><b>Commission on verified paid sales</b></td></tr>${LEVELS.map(([a, b]) => `<tr><td style="padding:4px 14px">${a}</td><td align="right" style="padding:4px 14px"><b>${b}</b></td></tr>`).join('')}<tr><td colspan="2" style="height:8px"></td></tr></table>
${BENEFITS.map(([a, b]) => p(`<b>${a}</b><br>${b}`, 'margin-bottom:10px')).join('')}` : ''}
${p(`${follow}<br><a href="${esc(page)}" style="color:#15428f">Open your ambassador page</a>`, 'margin-top:20px')}
${p(`Thank you,<br><b>Team ${esc(company)}</b>`, 'margin-bottom:0')}</td></tr></table></td></tr></table></body></html>`;
  return { subject: `We are happy to have you as our ${role} | ${company}`, text, html };
}
