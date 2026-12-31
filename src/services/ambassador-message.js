// The welcome message for an approved ambassador (Admin → Ambassadors → WhatsApp; *…* is bold there). It speaks for the company:
// no name of a person, neither the ambassador's nor the sender's. The benefits are those of the "Student ambassador benefits" sheet.
const LEVELS = [['Starter ambassador', '5%'], ['Active ambassador (30+ paid sales)', '7.5%'], ['Top ambassador (50+ paid sales)', '10%']];
const BENEFITS = [
  ['Career value', 'Internship unlock at 70% course progress, with priority review for top performers.'],
  ['Sponsored skill course', 'InGage sponsors one of its courses, for example after your first 5 verified sales or an onboarding milestone.'],
  ['Placement support', 'Assured internship and placement support.'],
  ['Recognition', 'Certificate, recommendation letter, leaderboard, Ambassador of the Month, and a path to Campus Lead and Regional Lead.'],
  ['Perks', 'Free hackathon prep bundle for the top 10 ambassadors.'],
];

export function ambassadorMessage({ company, origin, ambassadorType, referralCode }) {
  const student = ambassadorType !== 'faculty', role = student ? 'Student Ambassador' : 'Faculty Ambassador';
  const link = `${origin}/courses?ref=${encodeURIComponent(referralCode)}`, page = `${origin}/${ambassadorType}-ambassador`;
  const hello = `We are happy to have you as a ${role} of ${company}!`;
  const share = `Share this link with ${student ? 'your friends' : 'your students'}. Everyone who joins with it is added to your members.`;

  return { text: [`Dear ${role},`, '', `*${hello}*`, '', '*Your ambassador link*', link, `Referral code: *${referralCode}*`, '', share, '',
    ...(student ? ['*Your benefits*', 'Commission on verified paid sales:', ...LEVELS.map(([a, b]) => `• ${a}: *${b}*`), '', ...BENEFITS.map(([a, b]) => `• *${a}:* ${b}`), ''] : []),
    '*See who joined and how they are learning*', page, '', 'Thank you,', `Team ${company}`].join('\n') };
}
