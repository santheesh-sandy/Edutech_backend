// older stored course names → current ones; used by flatten-db.js once
module.exports = (c)=>{ const o={...c};
  if(Array.isArray(o.curriculum)) o.curriculum=o.curriculum.map(m=>{const {moduleId,...r}=m; const x=moduleId!==undefined?{moduleCode:moduleId,...r}:{...r};
    if(Array.isArray(x.lessons)) x.lessons=x.lessons.map(l=>{const {lessonId,...q}=l; return lessonId!==undefined?{lessonCode:lessonId,...q}:q}); return x;});
  if(Array.isArray(o.capstoneProjects)) o.capstoneProjects=o.capstoneProjects.map(p=>{const {id,...r}=p; return id!==undefined?{capstoneCode:id,...r}:r});
  if(Array.isArray(o.salaryRanges)) o.salaryRanges=o.salaryRanges.map(s=>Array.isArray(s)&&s.length===3?{jobRole:s[0],minLakhs:s[1],maxLakhs:s[2]}:s);
  return o; };
