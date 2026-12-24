// The day learning opens for a course that is already on sale (courses.learningStartsOn, yyyy-mm-dd, from 00:00 India
// time; Admin → Courses → Edit). Before it learners can enroll and pay, but get no lesson files and no test questions.
// The date set in Admin counts; emptied there ('') = open at once. A course saved without the field uses the dates below:
// the OPEN courses are open now, MIRP starts on 2 January 2027 and every other course on 10 January 2027.
const OPEN = new Set([
  1, 2, 4, 6, 7, 8,       // IT Network System Administrator, PCB Design, AR VR, Cyber Security, Mobile App, EV Technology
  10, 11, 13, 14, 16, 20, // IoT Applications (ESP32), Network Cabling, Data Analytics, Industry 4.0 & 5.0, IoT & Sensors, Game Development
  105, 106, 107, 108,     // Data Engineering, Robotics and Cobotics, Generative AI, Business Intelligence
]);
const MIRP = 27;
function builtIn(courseNumber) {
  if (courseNumber === MIRP) return '2027-01-02';
  return OPEN.has(courseNumber) || courseNumber >= 900000 ? '' : '2027-01-10'; // 900000 and up: not portal courses
}

export function startDay(courseNumber, saved) {
  const day = saved == null ? builtIn(Number(courseNumber)) : String(saved);
  return Number.isNaN(Date.parse(day + 'T00:00:00+05:30')) ? '' : day;
}
export function hasStarted(courseNumber, saved, now = Date.now()) {
  const day = startDay(courseNumber, saved);
  return !day || now >= Date.parse(day + 'T00:00:00+05:30');
}
