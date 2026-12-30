// Which InGage courses an opening matches, read from its title ("Embedded Software Intern" → Embedded System Design …).
//   coursesFor(title, courses)  → [courseNumber …], [] when the opening fits no course (it is then not kept)
// Built-in courses have the words below. A course added by Admin is matched by its own title and job roles.
// Plain "software engineer" or "graduate trainee" titles match nothing on purpose: no course teaches exactly that.
const RULES = {
  1: /\b(system|network|it|infra(structure)?) admin|\bnetwork(ing)?\b.*\b(engineer|support|technician|intern(ship)?|trainee)|\bnoc\b|\bit (support|intern(ship)?|infrastructure)|(technical|desktop) support|support engineer|cloud (support|engineer)/,
  2: /\bpcb\b|\b(hardware|electronics) (design|engineer|intern)|\bcircuit design|\bsmt\b|electronics and communication/,
  3: /\blidar\b|\bgis\b|geospatial|photogrammetry|remote sensing|\bsurveyor\b/,
  4: /\b(ar|vr|xr|mr)\b|augmented reality|virtual reality|\bunity\b|\b3d (artist|animation|environment|model)/,
  5: /digital twin|\bsimulation (engineer|intern)|\bunity\b|\b(ar\/vr|xr)\b/,
  6: /cyber|(information|network|data ?cent(er|re)|cloud|application) security|security (engineer|analyst|research|consultant|operations|intern)|\bsoc\b|penetration test|ethical hack|threat (intel|advisor)|\bosint\b/,
  7: /\b(android|ios|flutter|react native|kotlin|swift)\b|\bmobile (app|application|developer|software)|\bapp develop|intern, mobile/,
  8: /\bev\b|electric vehicle|\bbattery\b|power electronics|\bautomotive\b/,
  9: /\brobot(s|ics|ic)?\b|\bplc\b|industrial automation|^(?!.*\btest).*\bautomation (engineer|intern\/engineer)\b|cobot/,
  10: /\biot\b|internet of things|\besp32\b|\bembedded\b/,
  11: /\bcabling\b|field (network|service) engineer|network (technician|installation|support)|structured cabling|fib(er|re) (optic|technician)/,
  12: /\bnetwork(ing)?\b.*\b(engineer|support|technician|intern(ship)?|trainee|admin)|\bnoc\b/,
  13: /\bdata (analyst|analytics|science|scientist|intelligence)|\banalytics\b|(reporting|reliability data) (analyst|developer)|business analyst|\bpython (developer|development|intern)/,
  14: /industry 4|smart (factory|manufactur)|industrial (automation|iot)|\bmanufacturing\b|\bplc\b|\bautomation applications\b/,
  15: /\bnetwork(ing)?\b.*\b(engineer|support|technician|intern(ship)?|trainee|admin)|\bnoc\b|\bit support/,
  16: /\biot\b|internet of things|\bsensors?\b|\bembedded\b/,
  17: /digital market|\bseo\b|\bsem\b|social media|performance market|content market|growth market|influencer|(google|meta) ads|email market/,
  18: /architectur(al|e) (visuali|3d|render|intern)|\b3d (visuali|render|artist|environment|model)|\bbim\b|interior design/,
  19: /metaverse|\bunity\b|\bunreal\b|\bxr\b|\bar\/vr\b|digital twin/,
  20: /\bgam(e|ing)\b(?!.*(sales|support|research))|\bunity\b|\bunreal\b/,
  21: /graphics? design|visual design|\bphotoshop\b|\bcreative 2d\b|\bvideo edit|brand design/,
  22: /data warehous|\betl\b|\bdata engineer|\bdatabase (engineer|developer|admin)|\bsql developer|\bsnowflake\b/,
  23: /\bembedded\b|\bfirmware\b|\bmicrocontroller|\bfpga\b|\bvlsi\b|\brtos\b/,
  24: /\b(qa|qae|sdet)\b|(software|api|manual|automation|system) test|test automation|in test\b|\btester\b|software quality|quality assurance (engineer|intern)/,
  25: /\bui ?[/&-]? ?ux\b|\bux\b|\bui design|product design|(experience|interaction) design/,
  27: /\bmanufacturing\b|\bproduction (engineer|trainee|engineering)|(engineering trainee|apprentice trainee|engineer trainee|trainee engineer).*(production|quality|mechanical|warehouse)|machine shop|\bcnc\b|\bindustrial engineer|quality (engineer|control|check)|\bmechanical engineer|\bmechanical intern|(graduate|diploma|technician).*(trainee|apprentice)/,
  103: 20, 104: 14, // an overview course: the openings of its main course
  105: /\bdata (engineer|pipeline|automation)|\betl\b|\bml data operations/,
  106: /\brobot(s|ics|ic)?\b|cobot|humanoid/,
  107: /\b(ai|genai|llm|rag|nlp|aiml|ml)\b|gen(erative)? ai|\bagentic|agenticai|machine learning|artific?i?al int|computer vision|\brpa\b|\bui ?path\b/,
  108: /\bpower ?bi\b|business intelligence|\btableau\b|\bbi (developer|analyst)|\bdata analyst|\banalytics\b|business analyst|reporting developer/,
};
// work no course prepares for, whatever else the title says
const NOT = /\b(sales|telesales|telecaller|business development|bde|bda|hr|human resources?|recruit(er|ment|ing)?|talent acquisition|onboarding|account(s|ant)|finance|fp&a|legal|campus ambassador|counsell?or|customer care|tutor|teacher|founder.?s.? office|executive assistant|commerciali[sz]ation|medical|nurse|pharma\w*|chef|driver)\b/;
// …but these stay
const NEVER = /casino|\bslots?\b|betting|gambling|rummy|regulatory affairs|\bhplc\b/;
const YET = /(engineer|developer|development|data analy|analytics|digital market)/;
const EMPTY = new Set('and the for with using of in to a an course program programme training essentials development design applications application basics advanced overview introduction system systems engineer developer trainee intern junior assistant associate specialist'.split(' '));

const clean = (s) => String(s || '').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
const safe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// a course added by Admin: one of its job roles, or its whole name, is in the title
function byName(title, c) {
  const names = [c.title, ...(c.jobRoles || [])].map((r) => clean(typeof r === 'string' ? r : r && (r.title || r.name)));
  return names.some((n) => {
    const words = n.split(/[^a-z0-9+#.]+/).filter((x) => x.length > 1 && !EMPTY.has(x));
    return words.length > 0 && n.length > 3 && words.every((x) => new RegExp(`(^|[^a-z0-9])${safe(x)}($|[^a-z0-9])`).test(title));
  });
}
export function coursesFor(rawTitle, courses) {
  const title = clean(rawTitle);
  if (!title || NEVER.test(title) || (NOT.test(title) && !YET.test(title.replace(/business development/g, '')))) return [];
  return courses.filter((c) => {
    let rule = RULES[c.courseNumber];
    if (typeof rule === 'number') rule = RULES[rule];
    return rule ? rule.test(title) : byName(title, c);
  }).map((c) => c.courseNumber).sort((a, b) => a - b);
}
