#!/usr/bin/env node
// Garde SEV1 mr#students — relations TypeORM string interdites.
// 1. Lint source : electron/backend/entities (tous les .ts) ne doit contenir AUCUN
//    OneToMany-string, ManyToOne-string, OneToOne-string, ManyToMany-string
//    (forme string = metadata perdues apres minify).
//    Forme exigee : closures lazy () => Entity (cf. grade.ts:69).
// 2. Garde bundle : dist-electron main js (si present) doit contenir 0 occurrence
//    des 4 motifs string ci-dessus (preuve que le main non-minifie garde les noms).
// Usage : node scripts/check-no-string-relations.cjs [--strict-dist]
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const ENTITIES_DIR = path.join(ROOT, "electron", "backend", "entities");
const DIST_DIR = path.join(ROOT, "dist-electron");

const PATTERNS = ["OneToMany(", "ManyToOne(", "OneToOne(", "ManyToMany("];

function hasStringRelation(src) {
  // Détecte Decorateur("String" — ex: @OneToMany("StudentEntity", "parent")
  return /(OneToMany|ManyToOne|OneToOne|ManyToMany)\(\s*["']/.test(src);
}

function countStringRelations(src) {
  const m = src.match(/(OneToMany|ManyToOne|OneToOne|ManyToMany)\(\s*["']/g);
  return m ? m.length : 0;
}

// 1. Lint source
const files = fs.readdirSync(ENTITIES_DIR).filter((f) => f.endsWith(".ts"));
let srcErrors = [];
for (const f of files) {
  const full = path.join(ENTITIES_DIR, f);
  const src = fs.readFileSync(full, "utf8");
  if (hasStringRelation(src)) {
    srcErrors.push(`${f}: ${countStringRelations(src)} occurrence(s) string-relation`);
  }
}
if (srcErrors.length > 0) {
  console.error("[guard-relations] FAIL source string-relations :");
  for (const e of srcErrors) console.error("  - " + e);
  process.exit(1);
}
console.log(`[guard-relations] OK source : ${files.length} fichiers entities, 0 string-relation`);

// 2. Garde dist-electron/main-*.js
const strictDist = process.argv.includes("--strict-dist");
let bundles = [];
if (fs.existsSync(DIST_DIR)) {
  bundles = fs.readdirSync(DIST_DIR).filter((f) => /^main-.*\.js$/.test(f) || f === "main.js");
}
if (bundles.length === 0) {
  const msg = "[guard-relations] SKIP dist : aucun dist-electron/main-*.js (rebuild requis pour preuve bundle)";
  if (strictDist) {
    console.error(msg + " --strict-dist => FAIL");
    process.exit(1);
  }
  console.log(msg);
  process.exit(0);
}
let distErrors = [];
for (const b of bundles) {
  const src = fs.readFileSync(path.join(DIST_DIR, b), "utf8");
  const n = countStringRelations(src);
  console.log(`[guard-relations] ${b} : ${n} string-relation (attendu 0)`);
  for (const p of PATTERNS) {
    // log détaillé : compte brut du motif avec quote (ex: OneToMany(")
    const c = (src.match(new RegExp(p.replace("(", "\\(") + '\\s*["\']', "g")) || []).length;
    if (c > 0) console.error(`  - ${b} contient ${c}x ${p}"..."`);
  }
  if (n !== 0) distErrors.push(`${b}: ${n}`);
}
if (distErrors.length > 0) {
  console.error("[guard-relations] FAIL dist : string-relations présentes dans le bundle main");
  process.exit(1);
}
console.log(`[guard-relations] OK dist : ${bundles.length} bundle(s) main, 0 string-relation`);
