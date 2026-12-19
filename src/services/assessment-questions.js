// The skill assessment (Dashboard → Skill Assessment): what it asks and how it maps to InGage courses.
//   1. Personal details and about you: stage, goal, hours a week (not scored; they shape the report)
//   2. Career role: the job the learner is aiming for (or "not sure yet"); each role lists the skill areas it needs
//   3. Interests (1–3 skill areas) and work style (how they learn, work and what drives them): not scored
//   4. For each skill area of the role (or of the interests, when not sure yet): a self-rating (1–5), then adaptive
//      technical questions served one at a time by the server: a right answer → harder, a wrong one → easier
// Every question has four options (the right one is written first here and moved around when shown), a difficulty
// (easy, medium, hard) and a topic (used for the skill-gap report). The right answers stay on the server.

// personal details asked first (the pre-assessment after sign-in); kept with the assessment in MongoDB
export const QUALIFICATIONS = ['10th / 12th', 'Diploma / ITI', 'Bachelor’s degree (UG)', 'Master’s degree (PG)', 'PhD / other'];
export const GENDERS = ['Female', 'Male', 'Other', 'Prefer not to say'];

export const PROFILE = [
  { code: 'stage', text: 'Which best describes you?', options: ['School / diploma student', 'College student', 'Fresh graduate', 'Working professional', 'Changing my career'] },
  { code: 'goal', text: 'What do you want most from InGage?', options: ['Get my first job', 'An internship', 'Grow in my current job', 'An industry certificate', 'Learn for a project or business'] },
  { code: 'hours', text: 'How much time can you give each week?', options: ['2–4 hours', '5–8 hours', '9–15 hours', 'More than 15 hours'] },
  // saved as mirpInterest on the assessment: Admin → Skill scores and Admin → MIRP list who is interested
  { code: 'mirpInterest', text: 'Are you interested in doing the Manufacturing Industry Readiness Program (MIRP)?', options: ['Interested', 'Not interested'] },
];

// MIRP interested → these questions instead of the rest (career role, interests, work style, technical round);
// the assessment is then complete and suggests the Silver package with the MIRP course (saved on the assessment by code)
export const MIRP_COURSE = 27;
export const MIRP_PACKAGE = 'silver';
export const MIRP_QUESTIONS = [
  { code: 'mirpExperience', text: 'Have you worked or trained in a manufacturing plant before?', options: ['Yes, I have worked in one', 'Only an internship or plant visit', 'No, this will be my first time'] },
  { code: 'mirpRole', text: 'Which manufacturing job interests you most?', options: ['Production and assembly', 'Quality and inspection', 'Maintenance', 'Not sure yet'] },
  { code: 'mirpPractical', text: 'Can you attend the 3 practical days at a partner manufacturing facility?', options: ['Yes, I can attend', 'Yes, but I need travel and stay details', 'Not sure yet'] },
  { code: 'mirpStart', text: 'When can you start the program?', options: ['Right away', 'Within a month', 'After my exams or notice period'] },
];

// how the learner works (not scored): used for study tips in the report and the package suggestion
export const WORK_STYLE = [
  { code: 'learningStyle', text: 'How do you learn best?', options: ['Watching videos and demos', 'Hands-on labs and projects', 'Reading notes and docs', 'Live classes with a mentor'] },
  { code: 'teamStyle', text: 'How do you like to work?', options: ['On my own', 'In a small team', 'Leading a team', 'Mix of both'] },
  { code: 'motivation', text: 'What motivates you most at work?', options: ['Solving hard problems', 'Building things people use', 'Creative design', 'Helping and leading people'] },
];
export const TIPS = {
  'Watching videos and demos': 'Watch each lesson video first, then repeat the demo yourself the same day.',
  'Hands-on labs and projects': 'Go straight to the labs and capstone projects; read the theory when you get stuck.',
  'Reading notes and docs': 'Use the lesson notes and the official docs; summarise each module in your own words.',
  'Live classes with a mentor': 'Book the live doubt sessions and ask your mentor to review your project work.',
  'On my own': 'Set a fixed weekly study slot and track progress on your dashboard.',
  'In a small team': 'Join the hackathons and team projects; pair up with a classmate for labs.',
  'Leading a team': 'Volunteer to lead a capstone team: it builds the skills employers look for.',
  'Mix of both': 'Study the lessons on your own, then do projects and hackathons in a team.',
};

// skill area → title, icon, courses (courseNumber) and the question bank: { q: text, o: four options (right first), d: difficulty, t: topic }
// The first four questions of each area are the original bank (kept in order: their codes are stored with old answers).
const E = 'easy', M = 'medium', H = 'hard';
const Q = (q, o, d, t) => ({ q, o, d, t });
export const AREAS = [
  { area: 'networking', title: 'Networking & IT infrastructure', icon: '🌐', courses: [15, 12, 1, 11], questions: [
    Q('What does a router do?', ['Connects different networks and forwards packets between them', 'Stores files for users', 'Prints documents on the network', 'Cools the server room'], E, 'Network devices'),
    Q('Which device connects computers in the same LAN using MAC addresses?', ['Switch', 'Modem', 'Firewall', 'Projector'], E, 'Network devices'),
    Q('How many usable host addresses does a /26 IPv4 subnet have?', ['62', '64', '30', '126'], H, 'Subnetting'),
    Q('Which protocol gives computers their IP address automatically?', ['DHCP', 'DNS', 'FTP', 'SMTP'], E, 'Network services'),
    Q('What does DNS do?', ['Turns domain names into IP addresses', 'Encrypts web traffic', 'Assigns MAC addresses', 'Measures network speed'], E, 'Network services'),
    Q('Which layer of the OSI model does IP work at?', ['Network layer (3)', 'Data link layer (2)', 'Transport layer (4)', 'Application layer (7)'], M, 'OSI model'),
    Q('Which port does HTTPS use by default?', ['443', '80', '21', '25'], M, 'Ports & protocols'),
    Q('What is the main difference between TCP and UDP?', ['TCP guarantees ordered, reliable delivery; UDP does not', 'UDP is always encrypted', 'TCP works only on wireless networks', 'UDP needs a three-way handshake'], M, 'Ports & protocols'),
    Q('What is a VLAN used for?', ['Splitting one physical switch into separate logical networks', 'Making Wi-Fi faster', 'Backing up a router', 'Replacing IP addresses'], M, 'Switching'),
    Q('Which routing protocol is a link-state protocol?', ['OSPF', 'RIP', 'HTTP', 'ARP'], H, 'Routing'),
    Q('What does NAT on a home router mainly do?', ['Lets many private addresses share one public IP address', 'Blocks every incoming email', 'Gives each device a MAC address', 'Turns IPv4 into IPv6 automatically'], H, 'Addressing'),
    Q('Which command shows the path packets take to reach a host?', ['traceroute / tracert', 'ipconfig /release', 'ping -t', 'netstat -r'], H, 'Troubleshooting'),
  ] },
  { area: 'cyber', title: 'Cyber security', icon: '🛡️', courses: [6], questions: [
    Q('An email asks you to "verify your bank password" through a link. This is most likely…', ['Phishing', 'A software update', 'A firewall rule', 'Encryption'], E, 'Social engineering'),
    Q('What does MFA add to a login?', ['A second proof of identity, such as a code on your phone', 'A longer username', 'Faster internet', 'A backup of your files'], E, 'Authentication'),
    Q('Which of these is a hashing algorithm?', ['SHA-256', 'AES', 'RSA', 'TLS'], M, 'Cryptography'),
    Q('In the CIA triad, "I" stands for…', ['Integrity', 'Internet', 'Identity', 'Inspection'], E, 'Security basics'),
    Q('Which password is the strongest?', ['A long passphrase with words, numbers and symbols', 'Your date of birth', 'password123', 'Your pet’s name'], E, 'Authentication'),
    Q('What does a firewall do?', ['Allows or blocks network traffic based on rules', 'Speeds up the CPU', 'Stores passwords', 'Repairs broken files'], M, 'Network security'),
    Q('Malware that encrypts your files and asks for payment is called…', ['Ransomware', 'Adware', 'Spyware', 'A cookie'], M, 'Malware'),
    Q('AES is an example of…', ['Symmetric encryption', 'Asymmetric encryption', 'A hashing function', 'A firewall'], M, 'Cryptography'),
    Q('SQL injection attacks target…', ['Applications that put user input into database queries without checking it', 'The power supply', 'Wi-Fi signal strength', 'Printer drivers'], H, 'Web security'),
    Q('What does a SIEM tool do?', ['Collects and analyses security logs to detect incidents', 'Designs network cables', 'Compresses video files', 'Runs payroll'], H, 'Security operations'),
    Q('The principle of least privilege means…', ['Each user gets only the access they need for their job', 'Everyone is an administrator', 'Passwords never expire', 'Only managers can use computers'], H, 'Access control'),
    Q('Which tool is used to capture and inspect network packets?', ['Wireshark', 'Photoshop', 'Excel', 'Figma'], H, 'Security tools'),
  ] },
  { area: 'iot', title: 'IoT & embedded systems', icon: '📡', courses: [10, 16, 23], questions: [
    Q('A DHT11 / DHT22 sensor measures…', ['Temperature and humidity', 'Distance', 'Light colour', 'Sound'], E, 'Sensors'),
    Q('What is special about the ESP32 compared with a basic Arduino Uno?', ['Built-in Wi-Fi and Bluetooth', 'It has no pins', 'It runs only on solar power', 'It cannot be programmed'], E, 'Microcontrollers'),
    Q('PWM on a microcontroller pin is mostly used to…', ['Control LED brightness or motor speed', 'Store data', 'Read a barcode', 'Connect to Wi-Fi'], M, 'Microcontroller I/O'),
    Q('MQTT is…', ['A lightweight publish/subscribe messaging protocol for IoT', 'A type of sensor', 'A programming language', 'A circuit board'], M, 'IoT protocols'),
    Q('An ultrasonic sensor such as the HC-SR04 measures…', ['Distance', 'Humidity', 'Voltage', 'Air quality'], E, 'Sensors'),
    Q('In Arduino code, the setup() function runs…', ['Once, when the board starts', 'Forever, again and again', 'Only when Wi-Fi connects', 'Every second'], E, 'Embedded programming'),
    Q('An analog-to-digital converter (ADC) is used to…', ['Read a varying voltage from a sensor as a number', 'Store files on an SD card', 'Send data over Wi-Fi', 'Drive a stepper motor'], M, 'Microcontroller I/O'),
    Q('Which bus uses just two wires (SDA and SCL) to talk to several sensors?', ['I2C', 'USB 3.0', 'HDMI', 'Ethernet'], M, 'Communication buses'),
    Q('Why is a pull-up resistor used on a push-button input?', ['To keep the input at a known HIGH level when the button is not pressed', 'To make the button brighter', 'To increase the supply voltage', 'To store the button state'], H, 'Circuits for IoT'),
    Q('In MQTT, what does the broker do?', ['Receives messages and forwards them to subscribers of each topic', 'Measures temperature', 'Writes the firmware', 'Powers the sensors'], H, 'IoT protocols'),
    Q('Deep-sleep mode on an ESP32 is used to…', ['Save battery by switching most of the chip off between readings', 'Run code faster', 'Increase Wi-Fi range', 'Erase the flash memory'], H, 'Power management'),
    Q('An RTOS (real-time operating system) on a microcontroller helps to…', ['Run several tasks with predictable timing', 'Design PCB layouts', 'Host a website for millions of users', 'Replace all sensors'], H, 'Embedded programming'),
  ] },
  { area: 'data', title: 'Data & analytics', icon: '📊', courses: [13, 22], questions: [
    Q('Which Python library is used most for working with tables of data?', ['pandas', 'pygame', 'flask', 'turtle'], E, 'Python for data'),
    Q('What does the SQL command SELECT do?', ['Reads rows from a table', 'Deletes a table', 'Creates a database user', 'Backs up the server'], E, 'SQL'),
    Q('The average of 4, 8 and 12 is…', ['8', '6', '12', '24'], E, 'Statistics'),
    Q('A data warehouse is mainly used for…', ['Analysis and reporting on historical data', 'Playing videos', 'Sending emails', 'Writing source code'], M, 'Data warehousing'),
    Q('Which chart is best to show how a value changes over months?', ['Line chart', 'Pie chart', 'Word cloud', 'Organisation chart'], E, 'Visualisation'),
    Q('The median of 3, 9, 4, 7, 5 is…', ['5', '4', '7', '9'], M, 'Statistics'),
    Q('Which SQL clause filters groups after GROUP BY?', ['HAVING', 'WHERE', 'ORDER BY', 'LIMIT'], M, 'SQL'),
    Q('What is "data cleaning"?', ['Fixing or removing wrong, duplicate or missing values', 'Deleting all old data', 'Encrypting a database', 'Formatting a hard disk'], M, 'Data preparation'),
    Q('An INNER JOIN between two tables returns…', ['Only the rows that match in both tables', 'Every row from both tables', 'Only the rows of the left table', 'Rows that match in neither table'], H, 'SQL'),
    Q('In ETL, the "T" step is where data is…', ['Transformed into the shape the warehouse needs', 'Typed in by hand', 'Transmitted by email', 'Thrown away'], H, 'Data warehousing'),
    Q('A correlation of −0.9 between two variables means…', ['A strong negative relationship: as one rises the other falls', 'No relationship at all', 'A weak positive relationship', 'One causes the other'], H, 'Statistics'),
    Q('In machine learning, overfitting means the model…', ['Learns the training data too closely and does badly on new data', 'Trains too fast', 'Uses too little memory', 'Always predicts zero'], H, 'Machine learning'),
  ] },
  { area: 'design', title: 'Design: UI/UX, graphics & 3D', icon: '🎨', courses: [25, 21, 18, 4], questions: [
    Q('UX design is mostly about…', ['How easy and pleasant a product is to use', 'The server hardware', 'Writing database queries', 'Network cabling'], E, 'UX basics'),
    Q('Which tool is widely used to design app and website screens?', ['Figma', 'Wireshark', 'Excel', 'Arduino IDE'], E, 'Design tools'),
    Q('Vector graphics are best for…', ['Logos that must stay sharp at any size', 'Photos of people', 'Video editing', 'Audio mixing'], M, 'Graphics'),
    Q('In colour theory, complementary colours are…', ['Opposite each other on the colour wheel', 'Always black and white', 'Next to each other on the wheel', 'Shades of one colour'], M, 'Colour theory'),
    Q('A wireframe is…', ['A simple layout sketch of a screen without final visuals', 'A 3D printer part', 'A type of font', 'A network diagram'], E, 'UX process'),
    Q('Which file format keeps a transparent background for a web image?', ['PNG', 'JPEG', 'BMP', 'TXT'], E, 'Graphics'),
    Q('A user persona is…', ['A fictional profile of a typical user, based on research', 'The designer’s CV', 'A login screen', 'A colour palette'], M, 'UX research'),
    Q('In 3D modelling, a polygon mesh is…', ['A surface made of connected vertices, edges and faces', 'A colour gradient', 'A lighting preset', 'A video codec'], M, '3D modelling'),
    Q('Good contrast between text and background mainly improves…', ['Accessibility and readability', 'File size', 'Download speed', 'Battery life'], H, 'Accessibility'),
    Q('In a design system, a "component" is…', ['A reusable UI element such as a button with defined states', 'A single pixel', 'A server process', 'A colour name'], H, 'Design systems'),
    Q('Usability testing means…', ['Watching real users try tasks to find where they struggle', 'Checking spelling only', 'Measuring screen brightness', 'Counting lines of code'], H, 'UX research'),
    Q('UV unwrapping in 3D is done to…', ['Lay a 3D surface flat so a 2D texture can be painted on it', 'Add more polygons', 'Remove the lights', 'Export to PDF'], H, '3D modelling'),
  ] },
  { area: 'software', title: 'Software, apps & games', icon: '💻', courses: [7, 24, 20], questions: [
    Q('A "bug" in software is…', ['A mistake that makes the program behave wrongly', 'A new feature', 'A type of computer', 'A design file'], E, 'Programming basics'),
    Q('Which language is used to build Android apps today, besides Java?', ['Kotlin', 'HTML', 'SQL', 'CSS'], E, 'Mobile development'),
    Q('Unity game scripts are usually written in…', ['C#', 'PHP', 'COBOL', 'Bash'], M, 'Game development'),
    Q('Automated software tests are run to…', ['Check the program still works after changes', 'Make the app bigger', 'Design the logo', 'Increase internet speed'], M, 'Testing'),
    Q('A loop in a program is used to…', ['Repeat a block of code', 'Store a password', 'Draw a logo', 'Connect to Wi-Fi'], E, 'Programming basics'),
    Q('Git is used for…', ['Tracking changes to code (version control)', 'Editing photos', 'Sending SMS', 'Designing circuits'], E, 'Version control'),
    Q('What is an API?', ['A defined way for one program to ask another for data or actions', 'A type of monitor', 'A virus', 'A spreadsheet formula'], M, 'APIs & web'),
    Q('In object-oriented programming, a class is…', ['A blueprint for creating objects', 'A loop that never ends', 'A database table', 'A network cable'], M, 'OOP'),
    Q('Binary search on a sorted list of n items takes about…', ['log₂(n) steps', 'n² steps', 'n steps always', '1 step always'], H, 'Algorithms'),
    Q('HTTP status code 404 means…', ['The requested resource was not found', 'Everything is OK', 'The server crashed', 'You must pay first'], H, 'APIs & web'),
    Q('A "git merge conflict" happens when…', ['Two branches change the same lines differently', 'The internet is slow', 'A file is too large to open', 'The laptop battery is low'], H, 'Version control'),
    Q('In a game loop, the "update" step usually…', ['Moves objects and applies game rules each frame', 'Downloads the whole game again', 'Closes the game', 'Changes the screen resolution'], H, 'Game development'),
  ] },
  { area: 'industry', title: 'Industry 4.0, robotics & digital twins', icon: '🏭', courses: [14, 9, 5, 19, 3], questions: [
    Q('Industry 4.0 is about…', ['Connecting machines with sensors, data and automation', 'Only paper records', 'Hand tools only', 'Printing newspapers'], E, 'Industry 4.0 basics'),
    Q('A digital twin is…', ['A live virtual copy of a real machine or process', 'Two identical computers', 'A backup hard disk', 'A video call'], E, 'Digital twins'),
    Q('A PLC in a factory is used to…', ['Control machines automatically', 'Design posters', 'Send emails', 'Store photos'], M, 'PLC & automation'),
    Q('SCADA systems are used to…', ['Monitor and control industrial processes', 'Edit videos', 'Write blog posts', 'Play music'], M, 'SCADA'),
    Q('A robot arm’s "end effector" is…', ['The tool at the end of the arm, such as a gripper', 'Its power cable', 'Its safety manual', 'The factory floor'], E, 'Robotics'),
    Q('Predictive maintenance uses sensor data to…', ['Fix machines before they fail', 'Paint the machines', 'Hire new staff', 'Count visitors'], E, 'Industry 4.0 basics'),
    Q('Ladder logic is a language used to program…', ['PLCs', 'Websites', 'Mobile games', 'Spreadsheets'], M, 'PLC & automation'),
    Q('"Degrees of freedom" of a robot arm means…', ['How many independent ways (joints) it can move', 'How many robots work together', 'Its top speed', 'Its weight in kg'], M, 'Robotics'),
    Q('OPC UA is mainly used for…', ['Secure data exchange between industrial machines and software', 'Editing 3D models', 'Mobile payments', 'Email encryption'], H, 'Industrial communication'),
    Q('In a closed-loop control system, feedback is used to…', ['Compare the output with the set point and correct the error', 'Turn the machine off', 'Print a report', 'Reduce the number of sensors'], H, 'Control systems'),
    Q('In a PID controller, the "I" (integral) part removes…', ['Steady-state error that builds up over time', 'All sensor noise', 'The need for power', 'Overshoot completely'], H, 'Control systems'),
    Q('OEE (overall equipment effectiveness) combines…', ['Availability, performance and quality', 'Price, weight and colour', 'Staff, salary and leave', 'Voltage, current and power'], H, 'Smart manufacturing'),
  ] },
  { area: 'electronics', title: 'Electronics, PCB & EV', icon: '🔋', courses: [2, 8], questions: [
    Q('Ohm\'s law is…', ['V = I × R', 'E = mc²', 'F = m × a', 'P = V + I'], E, 'Circuit basics'),
    Q('A PCB is…', ['A printed circuit board that holds and connects components', 'A type of battery', 'A computer program', 'A cooling fan'], E, 'PCB design'),
    Q('Most electric cars today use which battery type?', ['Lithium-ion', 'Lead-acid only', 'Alkaline AA cells', 'Paper batteries'], M, 'EV batteries'),
    Q('A diode lets current flow…', ['In one direction only', 'In both directions equally', 'Only when it is cold', 'Never'], E, 'Components'),
    Q('Which instrument measures voltage, current and resistance?', ['Multimeter', 'Thermometer', 'Barometer', 'Speedometer'], E, 'Measurement'),
    Q('Two 100 Ω resistors in series give a total of…', ['200 Ω', '50 Ω', '100 Ω', '10 000 Ω'], M, 'Circuit basics'),
    Q('Two 100 Ω resistors in parallel give a total of…', ['50 Ω', '200 Ω', '100 Ω', '0 Ω'], M, 'Circuit basics'),
    Q('A Gerber file is used to…', ['Send a PCB design to the manufacturer', 'Store a song', 'Program a microcontroller', 'Draw a schematic by hand'], M, 'PCB design'),
    Q('Power used by a 12 V device drawing 2 A is…', ['24 W', '6 W', '14 W', '10 W'], H, 'Power'),
    Q('A BMS in an electric vehicle…', ['Monitors and balances the battery cells and protects them', 'Plays music in the car', 'Steers the wheels', 'Controls the headlights only'], H, 'EV batteries'),
    Q('Regenerative braking in an EV…', ['Turns the motor into a generator to recharge the battery while slowing down', 'Uses only friction pads', 'Switches the car off', 'Heats the cabin'], H, 'EV systems'),
    Q('A MOSFET in a circuit is mainly used as…', ['An electronically controlled switch or amplifier', 'A battery', 'A fuse that never resets', 'A display'], H, 'Components'),
  ] },
  { area: 'marketing', title: 'Digital marketing', icon: '📣', courses: [17], questions: [
    Q('SEO stands for…', ['Search Engine Optimisation', 'Social Email Order', 'Secure Online Exchange', 'Sales Entry Option'], E, 'SEO'),
    Q('CTR in online ads means…', ['Click-through rate', 'Cost to run', 'Customer total revenue', 'Content type ratio'], E, 'Ads metrics'),
    Q('Which is a paid search advertising platform?', ['Google Ads', 'Notepad', 'Wireshark', 'Arduino'], E, 'Paid ads'),
    Q('A "conversion" in marketing is…', ['A visitor doing the action you want, such as buying or signing up', 'Changing currency', 'A file format change', 'A broken link'], M, 'Analytics'),
    Q('A "target audience" is…', ['The group of people a campaign is meant to reach', 'Every internet user', 'The marketing team', 'A search engine'], E, 'Marketing basics'),
    Q('Which tool tracks website visitors and their behaviour?', ['Google Analytics', 'Microsoft Paint', 'Arduino IDE', 'AutoCAD'], M, 'Analytics'),
    Q('A backlink is…', ['A link from another website to yours', 'A broken button', 'An old email', 'A website’s login page'], M, 'SEO'),
    Q('An A/B test compares…', ['Two versions of a page or ad to see which performs better', 'Two search engines', 'Two currencies', 'Two web hosts'], M, 'Optimisation'),
    Q('CPC (cost per click) is worked out as…', ['Total ad spend ÷ number of clicks', 'Clicks ÷ impressions', 'Revenue − cost', 'Impressions × clicks'], H, 'Ads metrics'),
    Q('ROAS (return on ad spend) of 4 means…', ['Every ₹1 spent on ads brought ₹4 in revenue', 'Four ads were shown', 'Four customers left', 'The ad ran for four days'], H, 'Ads metrics'),
    Q('A marketing funnel usually moves from…', ['Awareness → consideration → conversion', 'Conversion → awareness → nothing', 'Payment → search → click', 'Logo → font → colour'], H, 'Strategy'),
    Q('Retargeting ads are shown to…', ['People who already visited your site or app', 'Only new users who never heard of you', 'Your own employees', 'Search engine robots'], H, 'Paid ads'),
  ] },
];

// career roles: the job a learner aims for → the skill areas it needs (most important first) and its icon.
// "explore" (not sure yet) uses the learner's interests instead.
export const ROLES = [
  { role: 'network-engineer', title: 'Network / IT infrastructure engineer', icon: '🌐', areas: ['networking', 'cyber'] },
  { role: 'cyber-analyst', title: 'Cyber security analyst', icon: '🛡️', areas: ['cyber', 'networking', 'software'] },
  { role: 'iot-engineer', title: 'IoT & embedded engineer', icon: '📡', areas: ['iot', 'electronics', 'software'] },
  { role: 'data-analyst', title: 'Data analyst', icon: '📊', areas: ['data', 'software'] },
  { role: 'software-developer', title: 'Software / app developer', icon: '💻', areas: ['software', 'data'] },
  { role: 'game-developer', title: 'Game developer', icon: '🎮', areas: ['software', 'design'] },
  { role: 'ui-ux-designer', title: 'UI/UX, graphic & 3D designer', icon: '🎨', areas: ['design', 'marketing'] },
  { role: 'automation-engineer', title: 'Automation & robotics engineer (Industry 4.0)', icon: '🏭', areas: ['industry', 'iot', 'electronics'] },
  { role: 'ev-engineer', title: 'Electronics, PCB & EV engineer', icon: '🔋', areas: ['electronics', 'iot'] },
  { role: 'digital-marketer', title: 'Digital marketer', icon: '📣', areas: ['marketing', 'data', 'design'] },
  { role: 'explore', title: 'Not sure yet — help me explore', icon: '🧭', areas: [] },
];

export const DIFFICULTIES = [E, M, H];
export const WEIGHT = { easy: 1, medium: 2, hard: 3 };
export const MAX_AREAS = 3;

const byArea = new Map(AREAS.map((a) => [a.area, a]));
const byRole = new Map(ROLES.map((r) => [r.role, r]));
export const areaOf = (code) => byArea.get(String(code));
export const roleOf = (code) => byRole.get(String(code));
export const questionCode = (area, i) => area + '-' + (i + 1);
// 'networking-3' → { area, i } (or null)
export function parseCode(code) {
  const m = /^([a-z]+)-(\d+)$/.exec(String(code || ''));
  const a = m && areaOf(m[1]), i = m ? +m[2] - 1 : -1;
  return a && i >= 0 && i < a.questions.length ? { area: a.area, i } : null;
}

// the right option moves around (the bank keeps it first): the same place for every learner, so nothing to remember.
// FNV-1a seeds a mulberry32 generator (a plain 32-bit LCG's low bits repeat, which put every right answer last).
function order(code, n) {
  let h = 2166136261;
  for (const ch of code) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const rnd = () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const idx = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  return idx;
}
// one question as shown: options in their shown order, and which shown option is right (server only)
export function shown(area, i) {
  const a = areaOf(area), q = a && a.questions[i];
  if (!q) return null;
  const code = questionCode(area, i), ord = order(code, q.o.length);
  return { code, area, text: q.q, options: ord.map((k) => q.o[k]), right: ord.indexOf(0), difficulty: q.d, topic: q.t };
}
// what the browser sees of one question: no right answer
export const publicQuestion = (s) => s && ({ code: s.code, area: s.area, text: s.text, options: s.options, difficulty: s.difficulty });

// the questions of the first (one-shot) assessment: the first four of each area
export const LEGACY_COUNT = 4;
// everything the browser needs, without the answers (adaptive questions come one at a time from /api/skills/answer)
export function questionsForBrowser() {
  return {
    profile: PROFILE,
    mirp: MIRP_QUESTIONS,
    workStyle: WORK_STYLE,
    roles: ROLES.map((r) => ({ role: r.role, title: r.title, icon: r.icon, areas: r.areas })),
    areas: AREAS.map((a) => ({ area: a.area, title: a.title, icon: a.icon, bank: a.questions.length,
      questions: a.questions.slice(0, LEGACY_COUNT).map((q, i) => publicQuestion(shown(a.area, i))) })),
    maxAreas: MAX_AREAS,
    qualifications: QUALIFICATIONS,
    genders: GENDERS,
  };
}

// how many adaptive questions each area gets: fewer areas → more questions each (about 15 in all)
export const perAreaFor = (n) => (n <= 1 ? 8 : n === 2 ? 6 : 5);
// the first difficulty from the learner's self-rating (1–5)
export const startLevel = (rating) => (rating >= 5 ? 2 : rating >= 3 ? 1 : 0);
// the next question of an area: unused, at the wanted difficulty (or the nearest one), picked at random among equals
export function pickQuestion(area, used, level, rnd = Math.random) {
  const a = areaOf(area); if (!a) return null;
  const free = a.questions.map((q, i) => ({ i, lv: DIFFICULTIES.indexOf(q.d) })).filter((x) => !used.includes(questionCode(area, x.i)));
  if (!free.length) return null;
  const best = Math.min(...free.map((x) => Math.abs(x.lv - level)));
  // at the same distance, prefer the easier one when going down and the harder one when going up is not possible
  const near = free.filter((x) => Math.abs(x.lv - level) === best);
  const lv = near.some((x) => x.lv === level) ? level : Math.min(...near.map((x) => x.lv));
  const pool = near.filter((x) => x.lv === lv);
  return shown(area, pool[Math.floor(rnd() * pool.length)].i);
}
