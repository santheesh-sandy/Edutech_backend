// The skill assessment (Dashboard → Skill Assessment): what it asks and how it maps to InGage courses.
//   1. About you: three questions (stage, goal, hours a week); not scored, they shape the report
//   2. Skill areas: the learner picks 1–3; each area lists the InGage courses it leads to (courseNumber)
//   3. For each chosen area: a self-rating (1–5) and four questions, from easy to hard
// The right answers stay on the server: the browser gets the questions without them (questionsForBrowser).

// personal details asked first (the pre-assessment after sign-in); kept with the assessment in MongoDB
export const QUALIFICATIONS = ['10th / 12th', 'Diploma / ITI', 'Bachelor’s degree (UG)', 'Master’s degree (PG)', 'PhD / other'];
export const GENDERS = ['Female', 'Male', 'Other', 'Prefer not to say'];

export const PROFILE = [
  { code: 'stage', text: 'Which best describes you?', options: ['School / diploma student', 'College student', 'Fresh graduate', 'Working professional', 'Changing my career'] },
  { code: 'goal', text: 'What do you want most from InGage?', options: ['Get my first job', 'An internship', 'Grow in my current job', 'An industry certificate', 'Learn for a project or business'] },
  { code: 'hours', text: 'How much time can you give each week?', options: ['2–4 hours', '5–8 hours', '9–15 hours', 'More than 15 hours'] },
];

// area → title, icon, courses (courseNumber) and four questions [text, options, index of the right option]
export const AREAS = [
  { area: 'networking', title: 'Networking & IT infrastructure', icon: '🌐', courses: [15, 12, 1, 11], questions: [
    ['What does a router do?', ['Connects different networks and forwards packets between them', 'Stores files for users', 'Prints documents on the network', 'Cools the server room'], 0],
    ['Which device connects computers in the same LAN using MAC addresses?', ['Switch', 'Modem', 'Firewall', 'Projector'], 0],
    ['How many usable host addresses does a /26 IPv4 subnet have?', ['62', '64', '30', '126'], 0],
    ['Which protocol gives computers their IP address automatically?', ['DHCP', 'DNS', 'FTP', 'SMTP'], 0],
  ] },
  { area: 'cyber', title: 'Cyber security', icon: '🛡️', courses: [6], questions: [
    ['An email asks you to "verify your bank password" through a link. This is most likely…', ['Phishing', 'A software update', 'A firewall rule', 'Encryption'], 0],
    ['What does MFA add to a login?', ['A second proof of identity, such as a code on your phone', 'A longer username', 'Faster internet', 'A backup of your files'], 0],
    ['Which of these is a hashing algorithm?', ['SHA-256', 'AES', 'RSA', 'TLS'], 0],
    ['In the CIA triad, "I" stands for…', ['Integrity', 'Internet', 'Identity', 'Inspection'], 0],
  ] },
  { area: 'iot', title: 'IoT & embedded systems', icon: '📡', courses: [10, 16, 23], questions: [
    ['A DHT11 / DHT22 sensor measures…', ['Temperature and humidity', 'Distance', 'Light colour', 'Sound'], 0],
    ['What is special about the ESP32 compared with a basic Arduino Uno?', ['Built-in Wi-Fi and Bluetooth', 'It has no pins', 'It runs only on solar power', 'It cannot be programmed'], 0],
    ['PWM on a microcontroller pin is mostly used to…', ['Control LED brightness or motor speed', 'Store data', 'Read a barcode', 'Connect to Wi-Fi'], 0],
    ['MQTT is…', ['A lightweight publish/subscribe messaging protocol for IoT', 'A type of sensor', 'A programming language', 'A circuit board'], 0],
  ] },
  { area: 'data', title: 'Data & analytics', icon: '📊', courses: [13, 22], questions: [
    ['Which Python library is used most for working with tables of data?', ['pandas', 'pygame', 'flask', 'turtle'], 0],
    ['What does the SQL command SELECT do?', ['Reads rows from a table', 'Deletes a table', 'Creates a database user', 'Backs up the server'], 0],
    ['The average of 4, 8 and 12 is…', ['8', '6', '12', '24'], 0],
    ['A data warehouse is mainly used for…', ['Analysis and reporting on historical data', 'Playing videos', 'Sending emails', 'Writing source code'], 0],
  ] },
  { area: 'design', title: 'Design: UI/UX, graphics & 3D', icon: '🎨', courses: [25, 21, 18, 4], questions: [
    ['UX design is mostly about…', ['How easy and pleasant a product is to use', 'The server hardware', 'Writing database queries', 'Network cabling'], 0],
    ['Which tool is widely used to design app and website screens?', ['Figma', 'Wireshark', 'Excel', 'Arduino IDE'], 0],
    ['Vector graphics are best for…', ['Logos that must stay sharp at any size', 'Photos of people', 'Video editing', 'Audio mixing'], 0],
    ['In colour theory, complementary colours are…', ['Opposite each other on the colour wheel', 'Always black and white', 'Next to each other on the wheel', 'Shades of one colour'], 0],
  ] },
  { area: 'software', title: 'Software, apps & games', icon: '💻', courses: [7, 24, 20], questions: [
    ['A "bug" in software is…', ['A mistake that makes the program behave wrongly', 'A new feature', 'A type of computer', 'A design file'], 0],
    ['Which language is used to build Android apps today, besides Java?', ['Kotlin', 'HTML', 'SQL', 'CSS'], 0],
    ['Unity game scripts are usually written in…', ['C#', 'PHP', 'COBOL', 'Bash'], 0],
    ['Automated software tests are run to…', ['Check the program still works after changes', 'Make the app bigger', 'Design the logo', 'Increase internet speed'], 0],
  ] },
  { area: 'industry', title: 'Industry 4.0, robotics & digital twins', icon: '🏭', courses: [14, 9, 5, 19, 3], questions: [
    ['Industry 4.0 is about…', ['Connecting machines with sensors, data and automation', 'Only paper records', 'Hand tools only', 'Printing newspapers'], 0],
    ['A digital twin is…', ['A live virtual copy of a real machine or process', 'Two identical computers', 'A backup hard disk', 'A video call'], 0],
    ['A PLC in a factory is used to…', ['Control machines automatically', 'Design posters', 'Send emails', 'Store photos'], 0],
    ['SCADA systems are used to…', ['Monitor and control industrial processes', 'Edit videos', 'Write blog posts', 'Play music'], 0],
  ] },
  { area: 'electronics', title: 'Electronics, PCB & EV', icon: '🔋', courses: [2, 8], questions: [
    ['Ohm\'s law is…', ['V = I × R', 'E = mc²', 'F = m × a', 'P = V + I'], 0],
    ['A PCB is…', ['A printed circuit board that holds and connects components', 'A type of battery', 'A computer program', 'A cooling fan'], 0],
    ['Most electric cars today use which battery type?', ['Lithium-ion', 'Lead-acid only', 'Alkaline AA cells', 'Paper batteries'], 0],
    ['A diode lets current flow…', ['In one direction only', 'In both directions equally', 'Only when it is cold', 'Never'], 0],
  ] },
  { area: 'marketing', title: 'Digital marketing', icon: '📣', courses: [17], questions: [
    ['SEO stands for…', ['Search Engine Optimisation', 'Social Email Order', 'Secure Online Exchange', 'Sales Entry Option'], 0],
    ['CTR in online ads means…', ['Click-through rate', 'Cost to run', 'Customer total revenue', 'Content type ratio'], 0],
    ['Which is a paid search advertising platform?', ['Google Ads', 'Notepad', 'Wireshark', 'Arduino'], 0],
    ['A "conversion" in marketing is…', ['A visitor doing the action you want, such as buying or signing up', 'Changing currency', 'A file format change', 'A broken link'], 0],
  ] },
];

const byArea = new Map(AREAS.map((a) => [a.area, a]));
export const areaOf = (code) => byArea.get(String(code));
export const questionCode = (area, i) => area + '-' + (i + 1);

// the right option moves around (the bank keeps it first): the same place for every learner, so nothing to remember
function order(code, n) {
  let h = 0; for (const ch of code) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const idx = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { h = (h * 1103515245 + 12345) >>> 0; const j = h % (i + 1); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  return idx;
}
// one question as shown: options in their shown order, and which shown option is right (server only)
export function shown(area, i) {
  const a = areaOf(area), q = a && a.questions[i];
  if (!q) return null;
  const code = questionCode(area, i), ord = order(code, q[1].length);
  return { code, area, text: q[0], options: ord.map((k) => q[1][k]), right: ord.indexOf(q[2]) };
}
// everything the browser needs, without the answers
export function questionsForBrowser() {
  return {
    profile: PROFILE,
    areas: AREAS.map((a) => ({ area: a.area, title: a.title, icon: a.icon, questions: a.questions.map((q, i) => { const s = shown(a.area, i); return { code: s.code, text: s.text, options: s.options }; }) })),
    maxAreas: 3,
    qualifications: QUALIFICATIONS,
    genders: GENDERS,
  };
}
