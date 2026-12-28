// IT Network System Administrator (course 1): put back its 9 modules (slides, videos and MCQ test each, on Amazon S3).
// An Admin → Courses save on 11 Dec 2026 left the course with 1 module; the full course is in data/course1-curriculum.json
// (made by the portal's scripts/export-built-in-quizzes.mjs from the same lessons learners had before).
//   npm run restore-course1                 shows what would change; nothing is written
//   npm run restore-course1 -- --apply      writes it
//   … -- --modules 10                      all 10 modules (module 10, Ubuntu, has slides and a test but no videos)
// Lessons the admin added to a module (e.g. the 3 IP addressing videos in module 1) stay, after that module's lessons.
// Lesson and test ids are the ones learners already have, so progress and scores stay; learners are re-linked after.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv, readConfig } from '../src/config/env.js';
import { connect } from '../src/config/database.js';
import { Course, CourseModule, CourseLesson, CourseQuizQuestion, CourseModuleMaterial, CourseCapstone } from '../src/models/index.js';
import { splitParts, joinParts, saveParts } from '../src/models/course-parts.js';
import { relinkCourse } from '../src/models/learner-enrollments.js';

const FILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'course1-curriculum.json');

// the full curriculum: built-in modules 1…count, each with the lessons the admin added that the built-in one lacks
export function mergeCourse1(current, builtIn, count = 9) {
  const now = Array.isArray(current) ? current : [];
  const byCode = Object.fromEntries(now.map((m, i) => [String(m.moduleCode || 'm' + (i + 1)), m]));
  const out = builtIn.slice(0, count).map((b) => {
    const was = byCode[b.moduleCode], have = new Set(b.lessons.map((l) => l.lessonCode));
    const extra = was ? (was.lessons || []).filter((l) => !have.has(l.lessonCode) && !b.lessons.some((x) => x.fileUrl && x.fileUrl === l.fileUrl)) : [];
    const keep = was ? Object.fromEntries(Object.entries(was).filter(([k]) => !['moduleCode', 'title', 'lessons', 'quiz'].includes(k))) : {};
    return { ...b, ...keep, lessons: [...b.lessons, ...extra], quiz: was && Array.isArray(was.quiz) && was.quiz.length ? was.quiz : b.quiz };
  });
  // modules the admin made beyond these stay at the end
  now.filter((m) => !out.some((o) => o.moduleCode === m.moduleCode)).forEach((m) => out.push(m));
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  loadDotEnv();
  const args = process.argv.slice(2), apply = args.includes('--apply');
  const count = (() => { const i = args.indexOf('--modules'); return i >= 0 ? Math.max(1, Math.min(10, +args[i + 1] || 9)) : 9; })();
  const config = readConfig();
  const { client } = await connect(process.env.MONGODB_URI, config.dbName);
  try {
    const doc = await Course.findOne({ courseNumber: 1 }).lean();
    if (!doc) throw new Error('Course 1 is not in the database (run npm run setup first)');
    const id = doc._id;
    const [modules, lessons, quiz, materials, capstones] = await Promise.all([CourseModule, CourseLesson, CourseQuizQuestion, CourseModuleMaterial, CourseCapstone]
      .map((M) => M.find({ courseId: id }).sort({ moduleNumber: 1, lessonNumber: 1, questionNumber: 1, materialNumber: 1, capstoneNumber: 1 }).lean()));
    const content = joinParts(doc, { modules, lessons, quiz, materials, capstones });
    const builtIn = JSON.parse(readFileSync(FILE, 'utf8'));
    const cur = mergeCourse1(content.curriculum, builtIn, count);
    const line = (m, i) => `  Module ${i + 1}: ${m.title} · ${(m.lessons || []).filter((l) => l.type === 'video').length} videos, ${(m.lessons || []).length} lessons, ${(m.quiz || []).length} MCQs`;
    console.log(`\n"${doc.title}" now: ${(content.curriculum || []).length} module(s)`); (content.curriculum || []).forEach((m, i) => console.log(line(m, i)));
    console.log(`\nAfter: ${cur.length} modules`); cur.forEach((m, i) => console.log(line(m, i)));
    if (!apply) { console.log('\nNothing written. Run again with --apply to save it.'); }
    else {
      const { parts } = splitParts({ curriculum: cur, capstoneProjects: content.capstoneProjects }, id, 1);
      await Course.collection.updateOne({ _id: id }, { $set: { moduleCount: cur.length, updatedAt: new Date() } });
      await saveParts(id, parts);
      console.log(`\nSaved: ${parts.modules.length} modules, ${parts.lessons.length} lessons, ${parts.quiz.length} MCQs. Re-linked ${await relinkCourse(1)} learner(s).`);
    }
  } finally { await client.close(); }
}
