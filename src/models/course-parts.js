// A course is stored flat in "courses"; its lists of objects each have their own collection, one document per item:
//   courseModules        modules, in order                    (courseId, moduleNumber)
//   courseLessons        lessons of each module, in order     (courseId, moduleId, lessonNumber)
//   courseQuizQuestions  quiz questions of each module         (courseId, moduleId, questionNumber)
//   courseModuleMaterials  files of each lesson or module, in order  (courseId, moduleId, lessonNumber or none, materialNumber)
//   courseCapstoneProjects      capstone projects, in order           (courseId, capstoneNumber)
// splitParts() takes a course (full names) apart for saving; joinParts() puts it back
// together, so the website still gets one course with its curriculum and capstones.
import { ObjectId } from '../utils/ids.js';
import { CourseModule } from './course-module.model.js';
import { CourseLesson } from './course-lesson.model.js';
import { CourseQuizQuestion } from './course-quiz-question.model.js';
import { CourseModuleMaterial } from './course-module-material.model.js';
import { CourseCapstone } from './course-capstone.model.js';

// fields of a course document that are counts of its parts (not course content)
export const PART_COUNT_FIELDS = ['moduleCount', 'capstoneCount'];
const LINKS = ['_id', 'courseId', 'courseNumber', 'moduleId'];
const strip = (d, extra) => Object.fromEntries(Object.entries(d).filter(([k]) => !LINKS.includes(k) && !extra.includes(k)));

// content → { course (flat, without the lists), parts }; counts are null when the course had no such list
export function splitParts(content, courseId, courseNumber) {
  const { curriculum, capstoneProjects, ...course } = content || {};
  const parts = { modules: [], lessons: [], quiz: [], materials: [], capstones: [] };
  course.moduleCount = Array.isArray(curriculum) ? curriculum.length : null;
  course.capstoneCount = Array.isArray(capstoneProjects) ? capstoneProjects.length : null;
  const link = { courseId, courseNumber };
  (curriculum || []).forEach((m, i) => {
    const { lessons, quiz, materials, ...mod } = m || {};
    const moduleId = new ObjectId();
    parts.modules.push({ _id: moduleId, ...link, moduleNumber: i + 1, ...mod,
      lessonCount: Array.isArray(lessons) ? lessons.length : null, quizQuestionCount: Array.isArray(quiz) ? quiz.length : null,
      materialCount: Array.isArray(materials) ? materials.length : null });
    (lessons || []).forEach((l, j) => {
      const { materials: files, ...lesson } = l || {};
      parts.lessons.push({ _id: new ObjectId(), ...link, moduleId, lessonNumber: j + 1, ...lesson });
      (files || []).forEach((x, n) => parts.materials.push({ _id: new ObjectId(), ...link, moduleId, lessonNumber: j + 1, materialNumber: n + 1, ...x }));
    });
    (quiz || []).forEach((q, j) => parts.quiz.push({ _id: new ObjectId(), ...link, moduleId, questionNumber: j + 1, ...q }));
    (materials || []).forEach((x, j) => parts.materials.push({ _id: new ObjectId(), ...link, moduleId, materialNumber: j + 1, ...x }));
  });
  (capstoneProjects || []).forEach((c, i) => parts.capstones.push({ _id: new ObjectId(), ...link, capstoneNumber: i + 1, ...c }));
  return { course, parts };
}

// a course document + its parts → content with curriculum and capstoneProjects (full names)
export function joinParts(doc, parts) {
  const out = { ...doc };
  for (const k of PART_COUNT_FIELDS) delete out[k];
  if (doc.moduleCount != null) {
    const byModule = (list) => list.reduce((m, x) => ((m[x.moduleId] ||= []).push(x), m), {});
    const L = byModule(parts.lessons), Q = byModule(parts.quiz), F = byModule((parts.materials || []).filter((x) => x.lessonNumber == null));
    const ofLesson = (parts.materials || []).filter((x) => x.lessonNumber != null).reduce((m, x) => ((m[x.moduleId + ':' + x.lessonNumber] ||= []).push(strip(x, ['lessonNumber', 'materialNumber'])), m), {});
    out.curriculum = parts.modules.map((m) => {
      const mod = strip(m, ['moduleNumber', 'lessonCount', 'quizQuestionCount', 'materialCount']);
      if (m.lessonCount != null) mod.lessons = (L[m._id] || []).map((l) => {
        const files = ofLesson[m._id + ':' + l.lessonNumber];
        return { ...strip(l, ['lessonNumber']), ...(files ? { materials: files } : {}) };
      });
      if (m.quizQuestionCount != null) mod.quiz = (Q[m._id] || []).map((q) => strip(q, ['questionNumber']));
      if (m.materialCount != null) mod.materials = (F[m._id] || []).map((x) => strip(x, ['materialNumber']));
      return mod;
    });
  }
  if (doc.capstoneCount != null) out.capstoneProjects = parts.capstones.map((c) => strip(c, ['capstoneNumber']));
  return out;
}

const MODELS = { modules: CourseModule, lessons: CourseLesson, quiz: CourseQuizQuestion, materials: CourseModuleMaterial, capstones: CourseCapstone };
const ORDER = { modules: { moduleNumber: 1 }, lessons: { lessonNumber: 1 }, quiz: { questionNumber: 1 }, materials: { materialNumber: 1 }, capstones: { capstoneNumber: 1 } };

// replace every part of this course. A module, lesson, question or capstone at the same place keeps its _id, so what
// links to it (learnerModuleProgress.moduleId, learnerQuizResults.moduleId) stays right after the course is edited.
export async function saveParts(courseId, parts) {
  const old = Object.fromEntries(await Promise.all(Object.entries(MODELS).map(async ([k, M]) => [k, await M.collection.find({ courseId }).toArray()])));
  const moduleIds = new Map(old.modules.map((m) => [m.moduleNumber, m._id]));
  const newModule = new Map(parts.modules.map((m) => [String(m._id), moduleIds.get(m.moduleNumber) || m._id]));
  const place = { lessons: (x) => x.moduleNumber + ':' + x.lessonNumber, quiz: (x) => x.moduleNumber + ':' + x.questionNumber, materials: (x) => x.moduleNumber + ':' + (x.lessonNumber || '') + ':' + x.materialNumber, capstones: (x) => String(x.capstoneNumber) };
  const numberOf = new Map([...old.modules, ...parts.modules].map((m) => [String(m._id), m.moduleNumber]));
  for (const k of ['lessons', 'quiz', 'materials']) for (const x of [...old[k], ...parts[k]]) x.moduleNumber = numberOf.get(String(x.moduleId));
  const ids = { lessons: new Map(old.lessons.map((x) => [place.lessons(x), x._id])), quiz: new Map(old.quiz.map((x) => [place.quiz(x), x._id])), materials: new Map(old.materials.map((x) => [place.materials(x), x._id])), capstones: new Map(old.capstones.map((x) => [place.capstones(x), x._id])) };
  const keep = {
    modules: parts.modules.map((m) => ({ ...m, _id: newModule.get(String(m._id)) })),
    lessons: parts.lessons.map(({ moduleNumber, ...x }) => ({ ...x, _id: ids.lessons.get(moduleNumber + ':' + x.lessonNumber) || x._id, moduleId: newModule.get(String(x.moduleId)) })),
    quiz: parts.quiz.map(({ moduleNumber, ...x }) => ({ ...x, _id: ids.quiz.get(moduleNumber + ':' + x.questionNumber) || x._id, moduleId: newModule.get(String(x.moduleId)) })),
    materials: parts.materials.map(({ moduleNumber, ...x }) => ({ ...x, _id: ids.materials.get(place.materials({ ...x, moduleNumber })) || x._id, moduleId: newModule.get(String(x.moduleId)) })),
    capstones: parts.capstones.map((x) => ({ ...x, _id: ids.capstones.get(place.capstones(x)) || x._id })),
  };
  await removeParts([courseId]);
  for (const [k, M] of Object.entries(MODELS)) if (keep[k].length) await M.collection.insertMany(keep[k], { ordered: true });
}
export async function removeParts(courseIds) {
  await Promise.all(Object.values(MODELS).map((M) => M.deleteMany({ courseId: { $in: courseIds } })));
}
// course documents → the same documents with curriculum and capstoneProjects put back
export async function withParts(docs) {
  const ids = docs.filter((d) => d.moduleCount != null || d.capstoneCount != null).map((d) => d._id);
  const got = {};
  // all parts read together, then grouped by course once
  await Promise.all(Object.entries(MODELS).map(async ([k, M]) => {
    got[k] = new Map();
    if (!ids.length) return;
    for (const x of await M.find({ courseId: { $in: ids } }).sort(ORDER[k]).lean()) {
      const id = String(x.courseId);
      if (got[k].has(id)) got[k].get(id).push(x); else got[k].set(id, [x]);
    }
  }));
  const of = (map, id) => map.get(String(id)) || [];
  return docs.map((d) => joinParts(d, { modules: of(got.modules, d._id), lessons: of(got.lessons, d._id), quiz: of(got.quiz, d._id), materials: of(got.materials, d._id), capstones: of(got.capstones, d._id) }));
}
