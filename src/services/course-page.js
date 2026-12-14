// The public page address (slug) of a portal course, when Admin saves the course.
import { Course } from '../models/index.js';
import { ApiError } from '../utils/api-error.js';

const FIRST_SETTING = 999000; // numbers from here up are job listings and hackathons, not courses
const slugOf = (title) => String(title || '').toLowerCase().normalize('NFKD').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');
const taken = (slug, courseNumber) => Course.exists({ courseNumber: { $ne: courseNumber }, $or: [{ slug }, { slugAliases: slug }] });

// the address typed in Admin: small letters, numbers and dashes, and not used by another course (empty = no page)
export async function checkPageAddress(row, courseNumber) {
  const d = row && row.content;
  if (!d || typeof d !== 'object' || d.slug === undefined) return;
  d.slug = String(d.slug ?? '').trim().toLowerCase();
  if (!d.slug) return;
  if (d.slug.length > 100 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.slug)) throw new ApiError(400, 'The page address can have small letters, numbers and dashes only, for example cloud-computing.', 'bad_slug');
  if (await taken(d.slug, +courseNumber || 0)) throw new ApiError(409, `Another course already uses the page address "${d.slug}".`, 'slug_taken');
}

// a new course gets an address from its title, so it has a public page at once
export async function newCoursePage(row) {
  if (row.courseNumber >= FIRST_SETTING || !row.content || row.isDeleted || row.content.slug !== undefined) return;
  const base = slugOf(row.content.title);
  if (!base) return;
  let slug = base;
  for (let n = 2; await taken(slug, row.courseNumber); n++) slug = `${base}-${n}`;
  row.content = { ...row.content, slug };
}
